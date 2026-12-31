"use strict";

/**
 * html-webpack-plugin still does `require("html-minifier-terser").minify`.
 * html-minifier-terser has no patched release for the December 2026 advisory
 * batch (GHSA-fqqw-8w82-9whr and related). html-minifier 5.8.3 is the
 * maintained package and is ESM-only, so this shim keeps the CJS entry and
 * forwards to that patched minifier.
 *
 * html-webpack-plugin assigns the return value and then `Promise.resolve`s
 * it, so an async minify is compatible with the current caller.
 */

/**
 * @param {unknown} options
 * @returns {unknown}
 */
function mapOptions(options) {
  if (options == null || typeof options !== "object" || Array.isArray(options)) {
    return options;
  }

  const mapped = { ...options };
  if (
    mapped.removeScriptTypeAttributes === true ||
    mapped.removeStyleLinkTypeAttributes === true
  ) {
    mapped.removeDefaultTypeAttributes = true;
  }
  delete mapped.removeScriptTypeAttributes;
  delete mapped.removeStyleLinkTypeAttributes;
  return mapped;
}

/**
 * @param {string} html
 * @param {Record<string, unknown> | undefined} options
 * @returns {Promise<string>}
 */
async function minify(html, options) {
  const loaded = await import("html-minifier");
  const minifyHtml =
    typeof loaded.minify === "function"
      ? loaded.minify
      : loaded.default && typeof loaded.default.minify === "function"
        ? loaded.default.minify
        : null;

  if (typeof minifyHtml !== "function") {
    throw new TypeError("html-minifier minify export missing");
  }

  return minifyHtml(html, mapOptions(options));
}

module.exports = { minify };
