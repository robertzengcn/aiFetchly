"use strict";

const { promisify } = require("util");

/**
 * Adapt glob 15's object export to the callback/function shape used by
 * glob 7 and glob 8 callers (rimraf 3, shelljs, mocha, cacache, asar,
 * node-gyp). Matching still runs in the vendored 15.0.20 implementation,
 * which includes the ignore-pattern fixes through GHSA-c239-qjhw-c3qg.
 *
 * @param {{ glob: Function, sync: Function }} impl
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

  function legacyGlob(pattern, options, callback) {
    if (typeof options === "function") {
      callback = options;
      options = undefined;
    }
    let pending;
    try {
      pending = officialGlob(pattern, options);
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

  // require('glob').glob.sync(...) and promisify(require('glob').glob)
  // both go through this function. .sync stays the official sync walker.
  legacyGlob.glob = legacyGlob;
  // util.promisify() would otherwise warn, because legacyGlob returns a
  // promise when no callback is passed. Callers such as cacache and asar
  // still promisify the export.
  legacyGlob[promisify.custom] = (pattern, options) => officialGlob(pattern, options);
  return legacyGlob;
}

module.exports = { createLegacyGlob };
