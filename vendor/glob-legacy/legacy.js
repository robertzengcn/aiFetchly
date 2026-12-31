"use strict";

const { promisify } = require("util");

/**
 * glob 7 treated `\` as a Windows path separator. glob 9+ treats `\` as an
 * escape unless `windowsPathsNoEscape` is set. `@electron/asar` crawls with
 * a src-plus-globstar pattern, and on Windows `src` comes from `path.join`,
 * so the pattern contains backslashes. Default the glob 7 behavior for
 * legacy callers unless they opted into escape semantics.
 *
 * @param {Record<string, unknown> | undefined} options
 * @param {NodeJS.Platform} [platform]
 * @returns {Record<string, unknown> | undefined}
 */
function withLegacyGlobOptions(options, platform = process.platform) {
  if (platform !== "win32") {
    return options;
  }
  if (options == null) {
    return { windowsPathsNoEscape: true };
  }
  if (typeof options !== "object") {
    return options;
  }
  if (
    Object.prototype.hasOwnProperty.call(options, "windowsPathsNoEscape") ||
    Object.prototype.hasOwnProperty.call(options, "allowWindowsEscape")
  ) {
    return options;
  }
  return { ...options, windowsPathsNoEscape: true };
}

/**
 * @param {Function} target
 * @param {string} name
 * @param {Function} value
 * @returns {void}
 */
function defineWrapped(target, name, value) {
  Object.defineProperty(target, name, {
    configurable: true,
    enumerable: true,
    writable: true,
    value,
  });
}

/**
 * Adapt glob 15's object export to the callback/function shape used by
 * glob 7 and glob 8 callers (rimraf 3, shelljs, mocha, cacache, asar,
 * node-gyp). Matching still runs in the vendored 15.0.20 implementation,
 * which includes the ignore-pattern fixes through GHSA-c239-qjhw-c3qg.
 *
 * @param {{ glob: Function, sync: Function, globSync?: Function, Glob?: Function }} impl
 * @returns {Function}
 */
function createLegacyGlob(impl) {
  if (
    impl == null ||
    typeof impl.glob !== "function" ||
    typeof impl.sync !== "function"
  ) {
    throw new TypeError(
      "glob legacy adapter expected glob 15's { glob, sync } export"
    );
  }

  const officialGlob = impl.glob;
  const officialSync = impl.sync;
  const officialGlobSync =
    typeof impl.globSync === "function" ? impl.globSync : impl.sync;
  const OfficialGlob = impl.Glob;

  function legacyGlob(pattern, options, callback) {
    if (typeof options === "function") {
      callback = options;
      options = undefined;
    }
    let pending;
    try {
      pending = officialGlob(pattern, withLegacyGlobOptions(options));
    } catch (error) {
      if (typeof callback === "function") {
        callback(error);
        return undefined;
      }
      throw error;
    }
    if (
      typeof callback === "function" &&
      pending != null &&
      typeof pending.then === "function"
    ) {
      pending.then(
        (value) => {
          callback(null, value);
        },
        (error) => {
          callback(error);
        }
      );
    }
    return pending;
  }

  const sources = [impl, officialGlob];
  for (const source of sources) {
    for (const key of Object.getOwnPropertyNames(source)) {
      if (
        key === "glob" ||
        key === "length" ||
        key === "name" ||
        key === "prototype"
      ) {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(legacyGlob, key)) {
        continue;
      }
      const descriptor = Object.getOwnPropertyDescriptor(source, key);
      if (descriptor) {
        Object.defineProperty(legacyGlob, key, descriptor);
      }
    }
  }

  defineWrapped(legacyGlob, "sync", (pattern, options) =>
    officialSync(pattern, withLegacyGlobOptions(options))
  );
  defineWrapped(legacyGlob, "globSync", (pattern, options) =>
    officialGlobSync(pattern, withLegacyGlobOptions(options))
  );
  if (typeof OfficialGlob === "function") {
    defineWrapped(
      legacyGlob,
      "Glob",
      class LegacyGlob extends OfficialGlob {
        /**
         * @param {string | string[]} pattern
         * @param {Record<string, unknown>} [options]
         */
        constructor(pattern, options) {
          super(pattern, withLegacyGlobOptions(options) ?? {});
        }
      }
    );
  }

  // require('glob').glob.sync(...) and promisify(require('glob').glob)
  // both go through this function. .sync stays the official sync walker
  // with glob 7 Windows path semantics restored.
  legacyGlob.glob = legacyGlob;
  // util.promisify() would otherwise warn, because legacyGlob returns a
  // promise when no callback is passed. Callers such as cacache and asar
  // still promisify the export.
  legacyGlob[promisify.custom] = (pattern, options) =>
    officialGlob(pattern, withLegacyGlobOptions(options));
  return legacyGlob;
}

module.exports = { createLegacyGlob, withLegacyGlobOptions };
