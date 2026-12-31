import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { withLegacyGlobOptions } from "../../../vendor/glob-legacy/legacy.js";

const require = createRequire(import.meta.url);

/**
 * Regression for Manual Release Build on Windows after glob 15:
 * `@electron/asar` crawls with a src-plus-globstar pattern. On Windows `src`
 * comes from `path.join`, so the pattern contains backslashes. glob 15 treats
 * `\` as an escape unless `windowsPathsNoEscape` is set, which left the
 * packaged asar missing `.vite` workers and renderer HTML.
 */
describe("glob legacy Windows asar crawl options", () => {
  it("defaults windowsPathsNoEscape on win32 for asar-style callers", () => {
    expect(withLegacyGlobOptions(undefined, "win32")).toEqual({
      windowsPathsNoEscape: true,
    });
    expect(withLegacyGlobOptions({ dot: true }, "win32")).toEqual({
      dot: true,
      windowsPathsNoEscape: true,
    });
    expect(
      withLegacyGlobOptions({ windowsPathsNoEscape: false }, "win32")
    ).toEqual({ windowsPathsNoEscape: false });
    expect(withLegacyGlobOptions({ dot: true }, "darwin")).toEqual({
      dot: true,
    });
  });

  it("keeps the installed glob callback export used by @electron/asar", () => {
    const glob = require("glob") as {
      (
        pattern: string,
        callback: (error: Error | null, matches?: string[]) => void
      ): void;
      sync: (pattern: string) => string[];
    };
    expect(typeof glob).toBe("function");
    expect(typeof glob.sync).toBe("function");
    const matches = glob.sync(
      path.join(process.cwd(), "vendor", "glob-legacy", "*.js")
    );
    expect(matches.some((entry) => entry.endsWith("legacy.js"))).toBe(true);
  });
});
