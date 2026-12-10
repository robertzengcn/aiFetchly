/**
 * macOS file open used by AI chat image clicks and file chips.
 *
 * Regression: AppleScript `choose application` returns an `application`
 * (StandardAdditions default). The old opener then did
 * `POSIX path of (chosenApp as alias)`, which raises error -1700 after
 * the user picks an app, so the image never opens.
 *
 * Correct path: Electron `shell.openPath`, which hands the file to the
 * default app (Preview for png/jpeg).
 */
import { readFileSync } from "fs";
import { describe, expect, it, vi } from "vitest";
import { openMacFile } from "@/utils/macOpenWith";

const AI_CHAT_IPC = "src/main-process/communication/ai-file-open-ipc.ts";

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[\s;{}()])\/\/.*$/gm, "$1");
}

describe("openMacFile", () => {
  it("opens the file with the default app via shell.openPath", async () => {
    const openPathFn = vi.fn(async () => "");
    const result = await openMacFile(
      "/Users/me/Library/Application Support/aiFetchly/image-1.png",
      openPathFn
    );
    expect(result).toBe("");
    expect(openPathFn).toHaveBeenCalledWith(
      "/Users/me/Library/Application Support/aiFetchly/image-1.png"
    );
  });

  it("returns the OS error when the file cannot be opened", async () => {
    const openPathFn = vi.fn(async () => "Failed to open path");
    await expect(
      openMacFile("/Users/me/missing.png", openPathFn)
    ).resolves.toBe("Failed to open path");
  });
});

describe("AI chat macOS file open", () => {
  it("does not coerce choose-application results to alias", () => {
    const ipcSource = stripComments(readFileSync(AI_CHAT_IPC, "utf8"));
    expect(ipcSource).not.toMatch(/choose application/);
    expect(ipcSource).not.toMatch(/as alias/);
    expect(ipcSource).toMatch(/openMacFile/);
    expect(ipcSource).toMatch(/@\/utils\/macOpenWith/);
  });
});
