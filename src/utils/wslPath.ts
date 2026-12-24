import { execFile } from "child_process";
import { readFileSync } from "fs";
import { platform } from "os";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

/** A hung `wslpath` must never block the main process longer than this (TODO-08). */
export const WSLPATH_TIMEOUT_MS = 2_000;

// WSL detection is memoized — /proc/sys/kernel/osrelease only changes on
// kernel upgrade, so we read it once per process lifetime.
let _isWSLCached: boolean | undefined;

export function isWsl(): boolean {
  if (_isWSLCached !== undefined) return _isWSLCached;
  if (platform() !== "linux") {
    _isWSLCached = false;
    return _isWSLCached;
  }
  try {
    const release = readFileSync(
      "/proc/sys/kernel/osrelease",
      "utf8"
    ).toLowerCase();
    _isWSLCached =
      release.includes("microsoft") || release.includes("wsl");
  } catch {
    _isWSLCached = false;
  }
  return _isWSLCached;
}

/**
 * Translate a WSL/Linux absolute path to a Windows path the Windows shell can
 * open (e.g. \\wsl.localhost\<distro>\home\...). Returns null when the
 * translation fails — callers fall back to xdg-open.
 *
 * Asynchronous and time-bounded (TODO-08): the translation used to be a
 * synchronous subprocess with no timeout, so a hung `wslpath` froze the
 * Electron main process for as long as the child chose to run.
 */
export async function wslPathToWindows(
  linuxPath: string
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("wslpath", ["-w", linuxPath], {
      encoding: "utf8",
      timeout: WSLPATH_TIMEOUT_MS,
    });
    const translated = stdout.trim();
    return translated.length > 0 ? translated : null;
  } catch {
    return null;
  }
}
