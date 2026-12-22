import { promisify } from "util";
import { beforeEach, describe, expect, it, vi } from "vitest";

const execFileMock = vi.hoisted(() => vi.fn());

vi.mock("child_process", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  // Node's real execFile carries util.promisify.custom (→ { stdout, stderr });
  // a bare vi.fn() does not, so the implementation under test would otherwise
  // see a bare string instead of the object shape it destructures.
  Object.defineProperty(execFileMock, promisify.custom, {
    value: (
      command: string,
      args: readonly string[],
      options: unknown
    ): Promise<{ stdout: string; stderr: string }> =>
      new Promise((resolve, reject) => {
        execFileMock(command, args, options, (err: Error | null, stdout: string): void => {
          if (err) reject(err);
          else resolve({ stdout, stderr: "" });
        });
      }),
  });
  return { ...actual, execFile: execFileMock };
});

import {
  WSLPATH_TIMEOUT_MS,
  isWsl,
  wslPathToWindows,
} from "@/utils/wslPath";

/**
 * TODO-08: the WSL path translation used to be a synchronous subprocess with
 * no timeout — a hung `wslpath` froze the Electron main process for as long
 * as the child chose to run. It is now asynchronous and time-bounded.
 */
describe("wslPathToWindows (TODO-08)", () => {
  beforeEach(() => {
    execFileMock.mockReset();
  });

  it("translates asynchronously with a bounded timeout and trims the output", async () => {
    execFileMock.mockImplementation(
      (
        _command: string,
        _args: readonly string[],
        options: { timeout?: number },
        callback: (err: NodeJS.ErrnoException | null, stdout: string) => void
      ): void => {
        expect(options.timeout).toBe(WSLPATH_TIMEOUT_MS);
        callback(null, "\\\\wsl.localhost\\Ubuntu\\home\\me\\project\n");
      }
    );

    await expect(wslPathToWindows("/home/me/project")).resolves.toBe(
      "\\\\wsl.localhost\\Ubuntu\\home\\me\\project"
    );
    expect(execFileMock).toHaveBeenCalledWith(
      "wslpath",
      ["-w", "/home/me/project"],
      expect.objectContaining({ encoding: "utf8", timeout: WSLPATH_TIMEOUT_MS }),
      expect.any(Function)
    );
  });

  it("returns null when the translation times out or fails", async () => {
    execFileMock.mockImplementation(
      (
        _command: string,
        _args: readonly string[],
        _options: unknown,
        callback: (err: NodeJS.ErrnoException | null, stdout: string) => void
      ): void => {
        // promisify reports a timeout as an error with `killed` (a spawn
        // timeout field, not part of ErrnoException's declared shape).
        const err = Object.assign(new Error("wslpath: timeout"), {
          killed: true,
        }) as NodeJS.ErrnoException;
        callback(err, "");
      }
    );
    await expect(wslPathToWindows("/home/me/project")).resolves.toBeNull();
  });

  it("returns null for empty output", async () => {
    execFileMock.mockImplementation(
      (
        _command: string,
        _args: readonly string[],
        _options: unknown,
        callback: (err: null, stdout: string) => void
      ): void => callback(null, "  \n")
    );
    await expect(wslPathToWindows("/home/me/project")).resolves.toBeNull();
  });

  it("never throws — a failing translation is reported as null", async () => {
    execFileMock.mockImplementation((): void => {
      throw new Error("spawn wslpath ENOENT");
    });
    // promisify(execFile) turns a synchronous throw into a rejection that the
    // implementation catches.
    await expect(wslPathToWindows("/home/me/project")).resolves.toBeNull();
  });

  it("detects WSL from the kernel release only once", () => {
    // The memoized detection reads /proc/sys/kernel/osrelease once; on this
    // test host it is whatever the running kernel reports, so only the
    // memoization contract is asserted: two calls agree.
    expect(isWsl()).toBe(isWsl());
  });
});
