import { spawnSync } from "child_process";
import { readFileSync } from "fs";
import { platform } from "os";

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
 */
export function wslPathToWindows(linuxPath: string): string | null {
  try {
    const result = spawnSync("wslpath", ["-w", linuxPath], {
      encoding: "utf8",
    });
    if (result.status === 0 && result.stdout) {
      return result.stdout.trim();
    }
    return null;
  } catch {
    return null;
  }
}
