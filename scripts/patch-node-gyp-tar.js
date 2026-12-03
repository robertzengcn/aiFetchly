"use strict";
/**
 * Patches node-gyp and @electron/node-gyp so header downloads work with tar 8.
 *
 * Why this exists:
 *   Dependabot alerts on `tar` < 8.0.2 (GHSA-25mm-r35j-6hgm and the December
 *   2026 node-tar set) are fixed only in tar 8. `resolutions` pins tar to
 *   ^8.1.0. tar 8 dropped Node.js streams: `tar.extract()` without `file`
 *   returns a promise and reads the `input` option. node-gyp 12 and
 *   @electron/node-gyp 10 still do:
 *
 *     pipeline(res.body, shaSum, tar.extract({ strip, cwd, filter, onwarn }))
 *
 *   That call throws ERR_MISSING_ARGS on tar 8, and a naive `input:` wrapper
 *   aborts the download: tar stops at the archive end marker, before the
 *   gzip trailer, and pipeline then destroys the source. The checksum must
 *   cover every byte of the download, including that trailer.
 *
 *   nodejs/node-gyp#3396 is still open, so the published releases do not
 *   depend on tar 8 yet. This postinstall rewrite is the same approach pnpm
 *   shipped for node-gyp 12.3.0. Remove it once both packages extract with
 *   tar 8 on their own.
 *
 * Idempotent. Walks node_modules so nested copies are patched too.
 * A node-gyp install.js that still requires tar, but matches neither the
 * vulnerable pipeline nor a tar 8 `input:` call, fails the script — silently
 * skipping that file would leave native rebuilds broken.
 */

const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "..");
const NODE_MODULES = path.join(PROJECT_ROOT, "node_modules");
const MARKER = "async function * hashedChunks ()";

const VULNERABLE = [
  "            await pipeline(",
  "              res.body,",
  "              // content checksum",
  "              new ShaSum((_, checksum) => {",
  "                const filename = path.basename(release.tarballUrl).trim()",
  "                contentShasums[filename] = checksum",
  "                log.verbose('content checksum', filename, checksum)",
  "              }),",
  "              tar.extract({",
  "                strip: 1,",
  "                cwd: tarExtractDir,",
  "                filter: isValid,",
  "                onwarn",
  "              })",
  "            )",
].join("\n");

const PATCHED = [
  "            // content checksum. tar 8 extract() reads `input` and stops at",
  "            // the archive end, before the gzip trailer. Hash every chunk,",
  "            // then drain the unread tail so the checksum covers the download.",
  "            const digester = crypto.createHash('sha256')",
  "            const chunks = res.body[Symbol.asyncIterator]()",
  "            async function * hashedChunks () {",
  "              for (let chunk = await chunks.next(); !chunk.done; chunk = await chunks.next()) {",
  "                digester.update(chunk.value)",
  "                yield chunk.value",
  "              }",
  "            }",
  "            try {",
  "              await tar.extract({",
  "                input: hashedChunks(),",
  "                strip: 1,",
  "                cwd: tarExtractDir,",
  "                filter: isValid,",
  "                onwarn",
  "              })",
  "              for (let chunk = await chunks.next(); !chunk.done; chunk = await chunks.next()) {",
  "                digester.update(chunk.value)",
  "              }",
  "            } finally {",
  "              if (typeof chunks.return === 'function') {",
  "                try {",
  "                  await chunks.return()",
  "                } catch (returnErr) {",
  "                  log.verbose('download body close', returnErr && returnErr.message)",
  "                }",
  "              }",
  "            }",
  "            const filename = path.basename(release.tarballUrl).trim()",
  "            const checksum = digester.digest('hex')",
  "            contentShasums[filename] = checksum",
  "            log.verbose('content checksum', filename, checksum)",
].join("\n");

/**
 * @param {string} contents
 * @returns {string | null} patched source, the original when already compatible, or null when the file is not a known node-gyp install.js
 */
function patchContents(contents) {
  const eol = contents.includes("\r\n") ? "\r\n" : "\n";
  const normalized = contents.replace(/\r\n/g, "\n");
  if (normalized.includes(MARKER)) {
    return contents;
  }
  if (/tar\.extract\(\{[\s\S]{0,240}\binput\s*:/.test(normalized)) {
    return contents;
  }
  if (!normalized.includes(VULNERABLE)) {
    return null;
  }
  const patched = normalized.replace(VULNERABLE, PATCHED);
  if (!patched.includes(MARKER) || patched.includes(VULNERABLE)) {
    return null;
  }
  return eol === "\r\n" ? patched.replace(/\n/g, "\r\n") : patched;
}

/**
 * @param {string} nodeModulesDir
 * @returns {string[]}
 */
function findInstallScripts(nodeModulesDir) {
  /** @type {string[]} */
  const results = [];
  /**
   * @param {string} dir
   * @returns {void}
   */
  function walk(dir) {
    /** @type {import('node:fs').Dirent[]} */
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.name === ".cache" || ent.name === ".bin") continue;
      const full = path.join(dir, ent.name);
      if (!ent.isDirectory()) continue;
      if (ent.name === "node-gyp") {
        const indexJs = path.join(full, "lib", "install.js");
        const pkgJson = path.join(full, "package.json");
        if (fs.existsSync(indexJs) && fs.existsSync(pkgJson)) {
          try {
            const pkg = JSON.parse(fs.readFileSync(pkgJson, "utf8"));
            if (pkg.name === "node-gyp" || pkg.name === "@electron/node-gyp") {
              results.push(indexJs);
            }
          } catch {
            // unreadable package.json — skip
          }
        }
      }
      walk(full);
    }
  }
  if (fs.existsSync(nodeModulesDir)) {
    walk(nodeModulesDir);
  }
  return results;
}

/**
 * @param {string} installJsPath
 * @returns {"patched" | "already" | "failed"}
 */
function patchFile(installJsPath) {
  let contents;
  try {
    contents = fs.readFileSync(installJsPath, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[patch-node-gyp-tar] could not read ${installJsPath}: ${message}`);
    return "failed";
  }

  const patched = patchContents(contents);
  if (patched === null) {
    console.warn(
      `[patch-node-gyp-tar] ${installJsPath} is not the known node-gyp download ` +
        "shape and has no tar 8 input: call. Refusing to leave it on tar 8."
    );
    return "failed";
  }
  if (patched === contents) {
    console.log(`[patch-node-gyp-tar] already compatible: ${installJsPath}`);
    return "already";
  }
  if (!contents.includes("require('crypto')") && !contents.includes('require("crypto")')) {
    console.warn(`[patch-node-gyp-tar] ${installJsPath} does not require crypto; skipping`);
    return "failed";
  }
  try {
    // install.js is a script. Reject a rewrite that does not parse.
    new Function(patched);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[patch-node-gyp-tar] patched text does not parse for ${installJsPath}: ${message}`);
    return "failed";
  }

  try {
    fs.writeFileSync(installJsPath, patched, "utf8");
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[patch-node-gyp-tar] could not write ${installJsPath}: ${message}`);
    return "failed";
  }
  console.log(`[patch-node-gyp-tar] patched tar 8 header download in ${installJsPath}`);
  return "patched";
}

/**
 * @param {{ nodeModulesDir?: string }} [options]
 * @returns {number}
 */
function main(options = {}) {
  const nodeModulesDir = options.nodeModulesDir || NODE_MODULES;
  if (!fs.existsSync(nodeModulesDir)) {
    console.log("[patch-node-gyp-tar] node_modules not found; skipping");
    return 0;
  }
  const targets = findInstallScripts(nodeModulesDir);
  if (targets.length === 0) {
    console.log("[patch-node-gyp-tar] no node-gyp install.js copies found");
    return 0;
  }
  let failed = 0;
  for (const target of targets) {
    if (patchFile(target) === "failed") failed += 1;
  }
  if (failed > 0) {
    console.warn(
      `[patch-node-gyp-tar] WARNING: ${failed} node-gyp copy(ies) were not patched`
    );
    return 1;
  }
  return 0;
}

module.exports = {
  MARKER,
  VULNERABLE,
  PATCHED,
  patchContents,
  findInstallScripts,
  patchFile,
  main,
};

if (require.main === module) {
  process.exit(main());
}
