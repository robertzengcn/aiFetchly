import { createRequire } from "node:module";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const projectRoot = path.resolve(__dirname, "../../..");

interface HtmlMinifierTerserShim {
  minify: (
    html: string,
    options?: Record<string, unknown>
  ) => Promise<string>;
}

describe("html-minifier-terser compatibility shim", () => {
  it("resolves to the vendored shim and minifies HTML with html-minifier", async () => {
    const manifest = require(path.join(
      projectRoot,
      "node_modules/html-minifier-terser/package.json"
    )) as { name: string; version: string };
    expect(manifest.name).toBe("html-minifier-terser");
    expect(manifest.version).toBe("9.0.0");

    const shim = require(path.join(
      projectRoot,
      "node_modules/html-minifier-terser"
    )) as HtmlMinifierTerserShim;

    const minified = await shim.minify(
      "<html>  <body>  <p>Hello</p>  <!-- hide -->  </body>  </html>",
      {
        collapseWhitespace: true,
        removeComments: true,
        removeScriptTypeAttributes: true,
        removeStyleLinkTypeAttributes: true,
      }
    );

    expect(minified).toContain("<p>Hello</p>");
    expect(minified).not.toContain("<!-- hide -->");
    expect(minified).not.toMatch(/\s{2,}/);
  });
});
