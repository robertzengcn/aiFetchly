/**
 * Shared ssr.noExternal lists for Electron worker Vite configs.
 *
 * Packaged workers under app.asar.unpacked cannot reliably resolve pure-JS
 * packages that only exist inside app.asar/node_modules. Force-bundle these
 * graphs instead of relying on NODE_PATH. Keep native/heavy deps external and
 * allowlist them in scripts/verify-packaged-childprocess.js.
 */

export const ZOD_SSR_NO_EXTERNAL = ["zod"];

export const UUID_SSR_NO_EXTERNAL = ["uuid"];

export const SANITIZE_HTML_SSR_NO_EXTERNAL = [
  "sanitize-html",
  "htmlparser2",
  "escape-string-regexp",
  "is-plain-object",
  "deepmerge",
  "parse-srcset",
  "postcss",
  "launder",
  "entities",
  "domhandler",
  "domutils",
  // vendor/domutils-legacy re-exports the real package as "domutils-core".
  // Bundling only "domutils" leaves a bare require("domutils-core") in
  // unpacked workers, which verify-packaged-childprocess rejects.
  "domutils-core",
  "domelementtype",
  "dom-serializer",
  "nanoid",
  "picocolors",
  "source-map-js",
  "dayjs",
];

export const TURNDOWN_SSR_NO_EXTERNAL = ["turndown", "@mixmark-io/domino"];

// js-yaml is a runtime require of the WorkspaceConfigWatchWorker bundle
// (PortableMemoryFileScanner parses portable-memory frontmatter). It is not in
// forge.config.js EXTERNAL_DEPENDENCIES, so electron-forge's keep-list drops it
// from the package and packageAfterPrune fails with "Packaged app is missing
// runtime dependencies required by generated bundles:
// WorkspaceConfigWatchWorker.js: js-yaml". js-yaml is pure JS, so bundle it into
// the worker instead of relying on NODE_PATH→asar from app.asar.unpacked.
export const JS_YAML_SSR_NO_EXTERNAL = ["js-yaml"];
