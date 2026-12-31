import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SANITIZE_HTML_SSR_NO_EXTERNAL } from "../../../vite.workerSsrNoExternal.mjs";
import { buildAndRunViteCjsBundle } from "./helpers/viteCjsBundle";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const fixtureEntryPath = path.join(
  testDir,
  "fixtures",
  "sanitizeHtmlViteEntry.mjs"
);
const sharedNoExternalPath = path.resolve(
  process.cwd(),
  "vite.workerSsrNoExternal.mjs"
);
const taskCodeViteConfigPath = path.resolve(
  process.cwd(),
  "vite.taskCode.config.mjs"
);
const websiteScraperViteConfigPath = path.resolve(
  process.cwd(),
  "vite.websiteContentScraper.config.mjs"
);

/**
 * Regression for Manual Release Build after the domutils vendor shim:
 *   Unresolvable packaged runtime dependencies:
 *   - .../app.asar.unpacked/.vite/build/taskCode.js requires domutils-core
 *   - .../websiteContentScraper.js requires domutils-core
 *
 * vendor/domutils-legacy re-exports the real package as "domutils-core".
 * Bundling only "domutils" leaves that nested require in unpacked workers.
 */
describe("sanitize-html domutils-core Vite bundle packaging", () => {
  it("lists domutils-core next to domutils in worker ssr.noExternal", () => {
    const shared = fs.readFileSync(sharedNoExternalPath, "utf-8");
    const taskCode = fs.readFileSync(taskCodeViteConfigPath, "utf-8");
    const websiteScraper = fs.readFileSync(
      websiteScraperViteConfigPath,
      "utf-8"
    );

    expect(shared).toMatch(/"domutils"/);
    expect(shared).toMatch(/"domutils-core"/);
    expect(taskCode).toMatch(/['"]domutils['"]/);
    expect(taskCode).toMatch(/['"]domutils-core['"]/);
    expect(websiteScraper).toMatch(/SANITIZE_HTML_SSR_NO_EXTERNAL/);
  });

  it("inlines domutils-core when the sanitize-html graph is force-bundled", async () => {
    const bundled = await buildAndRunViteCjsBundle({
      entryPath: fixtureEntryPath,
      tempPrefix: "aifetchly-sanitize-html-domutils-bundled-",
      fileName: "sanitize-html-domutils-bundled.cjs",
      ssrNoExternal: [...SANITIZE_HTML_SSR_NO_EXTERNAL],
      minify: false,
    });
    expect(bundled.code).not.toMatch(/require\(\s*["']domutils-core["']\s*\)/);
    expect(bundled.code).not.toMatch(/require\(\s*["']domutils["']\s*\)/);
    expect(bundled.run?.status).toBe(0);
    expect(bundled.combinedOutput).toContain("sanitize-html-vite-ok");

    const external = await buildAndRunViteCjsBundle({
      entryPath: fixtureEntryPath,
      tempPrefix: "aifetchly-sanitize-html-domutils-external-",
      fileName: "sanitize-html-domutils-external.cjs",
      ssrNoExternal: SANITIZE_HTML_SSR_NO_EXTERNAL.filter(
        (name) => name !== "domutils-core"
      ),
      skipRun: true,
      minify: false,
    });
    expect(external.code).toMatch(/require\(\s*["']domutils-core["']\s*\)/);
  });
});
