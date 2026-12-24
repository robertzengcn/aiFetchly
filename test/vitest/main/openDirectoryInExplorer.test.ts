import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The opener's default dependencies import `shell` from electron; every
// test injects its own platform openers, so a stub is enough.
vi.mock("electron", () => ({
  shell: { openPath: vi.fn().mockResolvedValue("") },
}));

import type { Mock } from "vitest";
import {
  openDirectoryInExplorer,
  type OpenDirectoryDeps,
} from "@/utils/openDirectoryInExplorer";

interface StatLike {
  isDirectory(): boolean;
}

interface Spies {
  stat: Mock<(targetPath: string) => Promise<StatLike>>;
  openWindows: Mock<(winPath: string) => Promise<string>>;
  openWindowsFromWsl: Mock<(winPath: string) => Promise<void>>;
  openMac: Mock<(dirPath: string) => Promise<string>>;
  openLinux: Mock<(dirPath: string) => Promise<void>>;
  wslPathToWindows: Mock<(linuxPath: string) => Promise<string | null>>;
}

function makeDeps(
  overrides: Partial<OpenDirectoryDeps> = {}
): { deps: OpenDirectoryDeps; spies: Spies } {
  const spies: Spies = {
    stat: vi.fn<(targetPath: string) => Promise<StatLike>>().mockResolvedValue({
      isDirectory: (): boolean => true,
    }),
    openWindows: vi.fn<(winPath: string) => Promise<string>>().mockResolvedValue(""),
    openWindowsFromWsl: vi
      .fn<(winPath: string) => Promise<void>>()
      .mockResolvedValue(undefined),
    openMac: vi.fn<(dirPath: string) => Promise<string>>().mockResolvedValue(""),
    openLinux: vi.fn<(dirPath: string) => Promise<void>>().mockResolvedValue(undefined),
    wslPathToWindows: vi
      .fn<(linuxPath: string) => Promise<string | null>>()
      .mockResolvedValue("C:\\wsl\\project"),
  };
  const deps: OpenDirectoryDeps = {
    stat: spies.stat,
    getPlatform: () => "linux",
    isWsl: () => false,
    wslPathToWindows: spies.wslPathToWindows,
    openWindows: spies.openWindows,
    openWindowsFromWsl: spies.openWindowsFromWsl,
    openMac: spies.openMac,
    openLinux: spies.openLinux,
    ...overrides,
  };
  return { deps, spies };
}

const DIR = path.join(os.tmpdir(), "aifetchly-opener-fixture");

let realDir = "";

beforeEach(() => {
  realDir = fs.mkdtempSync(path.join(os.tmpdir(), "aifetchly-opener-real-"));
  fs.writeFileSync(path.join(realDir, "sentinel.txt"), "keep me");
});

afterEach(() => {
  fs.rmSync(realDir, { recursive: true, force: true });
});

describe("openDirectoryInExplorer — validation (FR-04.2/04.3)", () => {
  it("rejects a relative path without touching the filesystem", async () => {
    const { deps, spies } = makeDeps();
    const result = await openDirectoryInExplorer("relative/project", deps);
    expect(result).toEqual({
      ok: false,
      code: "invalid_path",
      message: "Project folder path is invalid.",
    });
    expect(spies.stat).not.toHaveBeenCalled();
  });

  it("rejects parent-directory traversal as defense in depth", async () => {
    const { deps, spies } = makeDeps();
    const result = await openDirectoryInExplorer("/tmp/../etc", deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("invalid_path");
    expect(spies.stat).not.toHaveBeenCalled();
  });

  it("reports not_found when the folder was deleted from disk", async () => {
    const { deps } = makeDeps({
      stat: vi.fn().mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" })),
    });
    const result = await openDirectoryInExplorer(DIR, deps);
    expect(result).toEqual({
      ok: false,
      code: "not_found",
      message: "Project folder not found on disk.",
    });
  });

  it("reports not_directory when the path is a file", async () => {
    const { deps } = makeDeps({
      stat: vi.fn().mockResolvedValue({ isDirectory: () => false }),
    });
    const result = await openDirectoryInExplorer(DIR, deps);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("not_directory");
  });
});

describe("openDirectoryInExplorer — platform dispatch (FR-04.4)", () => {
  it("opens a Windows folder through shell.openPath and surfaces its error", async () => {
    const { deps, spies } = makeDeps({ getPlatform: () => "win32" });
    await expect(openDirectoryInExplorer("C:\\Users\\me\\project", deps)).resolves.toEqual({ ok: true });
    expect(spies.openWindows).toHaveBeenCalledWith("C:\\Users\\me\\project");

    spies.openWindows.mockResolvedValueOnce("No association");
    const failed = await openDirectoryInExplorer("C:\\Users\\me\\project", deps);
    expect(failed).toEqual({ ok: false, code: "open_failed", message: "No association" });
  });

  it("opens a macOS folder through shell.openPath", async () => {
    const { deps, spies } = makeDeps({ getPlatform: () => "darwin" });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.openMac).toHaveBeenCalledWith(DIR);
    expect(spies.openLinux).not.toHaveBeenCalled();
  });

  it("opens a native Linux folder with a detached xdg-open (never shell.openPath)", async () => {
    const { deps, spies } = makeDeps({ getPlatform: () => "linux", isWsl: () => false });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.openLinux).toHaveBeenCalledWith(DIR);
    expect(spies.openWindowsFromWsl).not.toHaveBeenCalled();
  });

  it("hands a WSL folder to the Windows host after wslpath translation", async () => {
    const { deps, spies } = makeDeps({ getPlatform: () => "linux", isWsl: () => true });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.wslPathToWindows).toHaveBeenCalledWith(DIR);
    expect(spies.openWindowsFromWsl).toHaveBeenCalledWith("C:\\wsl\\project", expect.any(Function));
    expect(spies.openLinux).not.toHaveBeenCalled();
  });

  it("falls back to xdg-open when wslpath translation fails", async () => {
    const { deps, spies } = makeDeps({
      getPlatform: () => "linux",
      isWsl: () => true,
      wslPathToWindows: vi.fn().mockResolvedValue(null),
    });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.openLinux).toHaveBeenCalledWith(DIR);
  });

  /**
   * TODO-08: results are REAL. A Windows host opener that rejects the
   * translated path falls back to the Linux opener; a helper that exits
   * nonzero is a failure; an unreadable folder is `inaccessible`, not missing.
   */
  it("falls back to the Linux opener when the Windows host opener rejects the translated path (TODO-08)", async () => {
    const rejectingHostOpener = vi.fn().mockRejectedValue(
      new Error("rundll32.exe exited with code 1")
    );
    const { deps, spies } = makeDeps({
      getPlatform: () => "linux",
      isWsl: () => true,
      openWindowsFromWsl: rejectingHostOpener,
    });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(rejectingHostOpener).toHaveBeenCalledWith("C:\\wsl\\project", expect.any(Function));
    expect(spies.openLinux).toHaveBeenCalledWith(DIR);
  });

  it("falls back after an unconfirmed WSL host handoff later fails", async () => {
    const { deps, spies } = makeDeps({
      getPlatform: () => "linux",
      isWsl: () => true,
      openWindowsFromWsl: vi.fn().mockResolvedValue("unconfirmed"),
    });
    const opener = vi.mocked(deps.openWindowsFromWsl!);
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true, unconfirmed: true });
    opener.mock.calls[0][1]?.();
    await vi.waitFor(() => expect(spies.openLinux).toHaveBeenCalledWith(DIR));
  });

  it("falls back to the Linux opener when the WSL translation itself fails (TODO-08)", async () => {
    const { deps, spies } = makeDeps({
      getPlatform: () => "linux",
      isWsl: () => true,
      wslPathToWindows: vi.fn().mockRejectedValue(new Error("wslpath timed out")),
    });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({ ok: true });
    expect(spies.openWindowsFromWsl).not.toHaveBeenCalled();
    expect(spies.openLinux).toHaveBeenCalledWith(DIR);
  });

  it("reports the Linux opener's failure exit after a rejected host hand-off (TODO-08)", async () => {
    const { deps } = makeDeps({
      getPlatform: () => "linux",
      isWsl: () => true,
      openWindowsFromWsl: vi.fn().mockRejectedValue(new Error("rundll32.exe exited with code 1")),
      openLinux: vi.fn().mockRejectedValue(new Error("xdg-open exited with code 2")),
    });
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({
      ok: false,
      code: "open_failed",
      message: "xdg-open exited with code 2",
    });
  });

  it("reports inaccessible — not not_found — when the folder exists but cannot be read (TODO-08)", async () => {
    const { deps, spies } = makeDeps();
    spies.stat.mockRejectedValueOnce(Object.assign(new Error("EACCES"), { code: "EACCES" }));
    await expect(openDirectoryInExplorer(DIR, deps)).resolves.toEqual({
      ok: false,
      code: "inaccessible",
      message: "Project folder could not be accessed on disk.",
    });
    expect(spies.openLinux).not.toHaveBeenCalled();
  });

  it("still reports not_found for ENOENT and ENOTDIR (TODO-08)", async () => {
    for (const code of ["ENOENT", "ENOTDIR"]) {
      const { deps, spies } = makeDeps();
      spies.stat.mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      const result = await openDirectoryInExplorer(DIR, deps);
      expect(result).toEqual({
        ok: false,
        code: "not_found",
        message: "Project folder not found on disk.",
      });
    }
  });

  it("reports open_failed when the platform opener throws", async () => {
    const { deps } = makeDeps({
      openLinux: vi.fn().mockRejectedValue(new Error("spawn xdg-open ENOENT")),
    });
    const result = await openDirectoryInExplorer(DIR, deps);
    expect(result).toEqual({
      ok: false,
      code: "open_failed",
      message: "spawn xdg-open ENOENT",
    });
  });
});

describe("openDirectoryInExplorer — real filesystem", () => {
  it("stats a real directory and leaves it untouched", async () => {
    const { deps, spies } = makeDeps();
    // Omit the injected stat so the real fs.stat runs against the temp dir.
    const { stat: _omitted, ...rest } = deps;
    void _omitted;
    const result = await openDirectoryInExplorer(realDir, rest);
    expect(result).toEqual({ ok: true });
    expect(spies.openLinux).toHaveBeenCalledWith(realDir);
    expect(fs.readFileSync(path.join(realDir, "sentinel.txt"), "utf8")).toBe("keep me");
  });
});
