import { describe, expect, it } from "vitest";
import {
  resolveCrashPromptParentWindow,
  type CrashPromptWindowLike,
} from "@/modules/diagnostics/CrashPromptDialog";

function makeWindow(
  overrides: Partial<CrashPromptWindowLike> = {}
): CrashPromptWindowLike {
  return {
    isDestroyed: () => false,
    isVisible: () => true,
    ...overrides,
  };
}

describe("CrashPromptDialog", () => {
  it("returns a visible live window so macOS can attach a non-blocking sheet", () => {
    const win = makeWindow();
    expect(resolveCrashPromptParentWindow(win)).toBe(win);
  });

  it("returns null when the main window is missing", () => {
    expect(resolveCrashPromptParentWindow(null)).toBeNull();
  });

  it("returns null when the main window is destroyed", () => {
    expect(
      resolveCrashPromptParentWindow(
        makeWindow({
          isDestroyed: () => true,
        })
      )
    ).toBeNull();
  });

  it("returns null when the main window is hidden so Electron cannot fall back to blocking runModal", () => {
    expect(
      resolveCrashPromptParentWindow(
        makeWindow({
          isVisible: () => false,
        })
      )
    ).toBeNull();
  });
});
