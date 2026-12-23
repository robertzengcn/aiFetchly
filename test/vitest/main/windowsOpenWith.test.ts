/**
 * Unit tests for Windows file open used by AI chat file chips.
 *
 * Regressions these catch:
 * - Typo export OpenAs_RunnableDLL → shell32 "missing entry" alert
 * - rundll32 / Start-Process -Verb OpenAs → app launches without the file
 */
import { EventEmitter } from "events";
import type { ChildProcess } from "child_process";
import { describe, expect, it, vi } from "vitest";
import {
  launchDetachedProcess,
  launchDetachedProcessChecked,
  openWindowsFile,
  openWindowsFileChecked,
  openWindowsFileFromWsl,
  openWindowsFileFromWslChecked,
  openWindowsOpenWithDialog,
} from "@/utils/windowsOpenWith";

/** A detached child process double: emits spawn/exit/error like the real one. */
function createChildProcessDouble(): ChildProcess {
  const proc = new EventEmitter() as EventEmitter & {
    unref: ReturnType<typeof vi.fn>;
  };
  proc.unref = vi.fn();
  return proc as unknown as ChildProcess;
}

describe("windowsOpenWith", () => {
  describe("openWindowsFile", () => {
    it("delegates to shell.openPath with the given Windows path", async () => {
      const openPathFn = vi.fn(async () => "");
      const result = await openWindowsFile(
        "C:\\Users\\me\\Documents\\ai-created.csv",
        openPathFn
      );
      expect(result).toBe("");
      expect(openPathFn).toHaveBeenCalledWith(
        "C:\\Users\\me\\Documents\\ai-created.csv"
      );
    });

    it("falls back to the Windows protocol handler when no default app opens the file", async () => {
      const proc = new EventEmitter() as EventEmitter & {
        unref: ReturnType<typeof vi.fn>;
      };
      proc.unref = vi.fn();
      const spawnFn = vi.fn(() => proc as unknown as ChildProcess);
      const openPathFn = vi.fn(async () => "Failed to open path");

      const openPromise = openWindowsFile(
        "C:\\Users\\me\\Documents\\ai-created.csv",
        openPathFn,
        spawnFn
      );
      await Promise.resolve();
      proc.emit("spawn");

      await expect(openPromise).resolves.toBe("");
      expect(spawnFn).toHaveBeenCalledWith(
        "rundll32.exe",
        [
          "url.dll,FileProtocolHandler",
          "C:\\Users\\me\\Documents\\ai-created.csv",
        ],
        expect.objectContaining({
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
      );
    });

    it("supports UNC paths from WSL translation", async () => {
      const openPathFn = vi.fn(async () => "");
      await openWindowsFile(
        "\\\\wsl.localhost\\Ubuntu\\home\\user\\out.md",
        openPathFn
      );
      expect(openPathFn).toHaveBeenCalledWith(
        "\\\\wsl.localhost\\Ubuntu\\home\\user\\out.md"
      );
    });
  });

  describe("openWindowsOpenWithDialog alias", () => {
    it("forwards to openWindowsFile", async () => {
      const openPathFn = vi.fn(async () => "");
      await openWindowsOpenWithDialog("C:\\tmp\\note.md", openPathFn);
      expect(openPathFn).toHaveBeenCalledWith("C:\\tmp\\note.md");
    });
  });

  describe("detached Windows host launch", () => {
    it("opens WSL paths through the Windows default file association", async () => {
      const proc = createChildProcessDouble();
      const spawnFn = vi.fn(() => proc);
      const openPromise = openWindowsFileFromWsl(
        "\\\\wsl.localhost\\Ubuntu\\home\\user\\image.png",
        spawnFn
      );

      proc.emit("spawn");
      await openPromise;

      expect(spawnFn).toHaveBeenCalledWith(
        "rundll32.exe",
        [
          "url.dll,FileProtocolHandler",
          "\\\\wsl.localhost\\Ubuntu\\home\\user\\image.png",
        ],
        expect.objectContaining({
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
      );
      expect(proc.unref).toHaveBeenCalledOnce();
    });

    it("rejects when a detached opener cannot be spawned", async () => {
      const proc = createChildProcessDouble();
      const spawnFn = vi.fn(() => proc);
      const launchPromise = launchDetachedProcess(
        "missing-opener",
        ["/tmp/image.png"],
        {},
        spawnFn
      );
      const spawnError = new Error("spawn missing-opener ENOENT");

      proc.emit("error", spawnError);

      await expect(launchPromise).rejects.toBe(spawnError);
      expect(proc.unref).not.toHaveBeenCalled();
    });
  });

  /**
   * TODO-08: helpers whose SPAWN used to count as success now report their
   * real result — a nonzero exit inside a bounded grace window is a failure,
   * a helper still running after it is assumed to be showing the folder.
   */
  describe("checked (real-result) launches", () => {
    it("resolves when the helper exits 0 and when it keeps running past the grace window", async () => {
      const exiting = createChildProcessDouble();
      const exitingLaunch = launchDetachedProcessChecked("xdg-open", ["/tmp/p"], {}, vi.fn(() => exiting), 1_000);
      exiting.emit("spawn");
      exiting.emit("exit", 0);
      await expect(exitingLaunch).resolves.toBe("opened");
      expect(exiting.unref).toHaveBeenCalledOnce();

      const running = createChildProcessDouble();
      const runningLaunch = launchDetachedProcessChecked("xdg-open", ["/tmp/p"], {}, vi.fn(() => running), 10);
      running.emit("spawn");
      await expect(runningLaunch).resolves.toBe("unconfirmed");
      expect(running.unref).toHaveBeenCalledOnce();
    });

    it("rejects when the helper exits nonzero inside the grace window", async () => {
      const proc = createChildProcessDouble();
      const launch = launchDetachedProcessChecked("xdg-open", ["/tmp/p"], {}, vi.fn(() => proc), 1_000);
      proc.emit("spawn");
      proc.emit("exit", 2);
      await expect(launch).rejects.toThrow("xdg-open exited with code 2");
    });

    it("reports signal termination and forwards a late failure", async () => {
      const killed = createChildProcessDouble();
      const launch = launchDetachedProcessChecked("xdg-open", [], {}, vi.fn(() => killed), 100);
      killed.emit("spawn");
      killed.emit("exit", null, "SIGTERM");
      await expect(launch).rejects.toThrow("SIGTERM");

      const slow = createChildProcessDouble();
      const lateFailure = vi.fn();
      const slowLaunch = launchDetachedProcessChecked("xdg-open", [], {}, vi.fn(() => slow), 1, lateFailure);
      slow.emit("spawn");
      await expect(slowLaunch).resolves.toBe("unconfirmed");
      slow.emit("exit", 2);
      expect(lateFailure).toHaveBeenCalledOnce();
    });

    it("rejects on a spawn error and never leaves the error unhandled", async () => {
      const proc = createChildProcessDouble();
      const launch = launchDetachedProcessChecked("missing", ["/tmp/p"], {}, vi.fn(() => proc), 1_000);
      proc.emit("error", new Error("spawn missing ENOENT"));
      await expect(launch).rejects.toThrow("spawn missing ENOENT");
      expect(proc.unref).not.toHaveBeenCalled();
    });

    it("hands a WSL path to the Windows host with a verified result", async () => {
      const proc = createChildProcessDouble();
      const spawnFn = vi.fn(() => proc);
      const launch = openWindowsFileFromWslChecked("\\\\wsl.localhost\\Ubuntu\\home\\user", spawnFn, 1_000);
      proc.emit("spawn");
      proc.emit("exit", 0);
      await expect(launch).resolves.toBe("opened");
      expect(spawnFn).toHaveBeenCalledWith(
        "rundll32.exe",
        ["url.dll,FileProtocolHandler", "\\\\wsl.localhost\\Ubuntu\\home\\user"],
        expect.objectContaining({ detached: true, stdio: "ignore", windowsHide: true })
      );
    });

    it("reports the ORIGINAL association error when the protocol-handler fallback also fails", async () => {
      const proc = createChildProcessDouble();
      const spawnFn = vi.fn(() => proc);
      const openPathFn = vi.fn().mockResolvedValue("No application registered");
      const result = openWindowsFileChecked("C:\\Users\\me\\project", openPathFn, spawnFn, 1_000);
      // The fallback spawns only after the association lookup resolved.
      await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
      proc.emit("spawn");
      proc.emit("exit", 1);
      await expect(result).resolves.toBe("No application registered");
      expect(openPathFn).toHaveBeenCalledWith("C:\\Users\\me\\project");
    });

    it("reports success when the protocol-handler fallback takes over", async () => {
      const proc = createChildProcessDouble();
      const spawnFn = vi.fn(() => proc);
      const openPathFn = vi.fn().mockResolvedValue("No application registered");
      const result = openWindowsFileChecked("C:\\Users\\me\\project", openPathFn, spawnFn, 1_000);
      await vi.waitFor(() => expect(spawnFn).toHaveBeenCalled());
      proc.emit("spawn");
      proc.emit("exit", 0);
      await expect(result).resolves.toBe("");
    });

    it("reports success without spawning when shell.openPath succeeds", async () => {
      const spawnFn = vi.fn();
      await expect(
        openWindowsFileChecked("C:\\Users\\me\\project", vi.fn().mockResolvedValue(""), spawnFn, 1_000)
      ).resolves.toBe("");
      expect(spawnFn).not.toHaveBeenCalled();
    });
  });
});
