import { describe, expect, it } from "vitest";
import * as fs from "fs";
import * as path from "path";

describe("CrashPromptParentGuard", () => {
  it("shows the unclean-shutdown prompt against the main window", () => {
    const backgroundPath = path.resolve(
      __dirname,
      "../../../../src/background.ts"
    );
    const source = fs.readFileSync(backgroundPath, "utf8");
    const promptStart = source.indexOf("async function maybeShowCrashPrompt");
    expect(promptStart).toBeGreaterThan(-1);
    const promptEnd = source.indexOf(
      "async function startDevBrowserBridge",
      promptStart
    );
    expect(promptEnd).toBeGreaterThan(promptStart);
    const promptSource = source.slice(promptStart, promptEnd);

    expect(promptSource).toContain("resolveCrashPromptParentWindow");
    expect(promptSource).toMatch(
      /dialog\.showMessageBox\(\s*parentWindow\s*,/
    );
    expect(promptSource).not.toMatch(
      /dialog\.showMessageBox\(\s*\{/
    );
  });
});
