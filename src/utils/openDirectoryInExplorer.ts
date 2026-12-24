import { promises as fs } from "fs";
import { platform } from "os";
import { openMacFile } from "@/utils/macOpenWith";
import { isWsl, wslPathToWindows } from "@/utils/wslPath";
import {
  launchDetachedProcessChecked,
  UNCONFIRMED_HANDOFF,
  type DetachedHandoff,
  openWindowsFileChecked,
  openWindowsFileFromWslChecked,
} from "@/utils/windowsOpenWith";

/**
 * Sidebar project actions (PRD FR-04): open a VALIDATED directory in the OS
 * file manager. Mirrors `openFileInDefaultApp` (ai-file-open-ipc) for platform
 * dispatch, but adds the directory contract the sidebar depends on: the path
 * must be absolute, must exist, and must be a folder — a project folder that
 * was deleted from disk reports `not_found` instead of silently opening the
 * user's home directory or an "Open With" dialog.
 *
 * Every dependency is injectable so unit tests cover all platforms without
 * spawning real OS processes.
 *
 * TODO-08: results are REAL, not "the helper spawned". A helper that exits
 * nonzero (xdg-open with no file manager, a protocol handler rejecting the
 * path) is `open_failed`; an unreadable folder is `inaccessible` rather than
 * "missing"; under WSL a Windows host opener that fails falls back to the
 * Linux opener instead of giving up.
 */

export interface OpenDirectoryDeps {
  readonly stat?: (targetPath: string) => Promise<{ isDirectory(): boolean }>;
  readonly getPlatform?: () => NodeJS.Platform;
  readonly isWsl?: () => boolean;
  readonly wslPathToWindows?: (linuxPath: string) => Promise<string | null>;
  /** Resolves with "" when opened (or handed off); any other string is the failure. */
  readonly openWindows?: (winPath: string) => Promise<string>;
  /** Rejects when the Windows host opener fails. */
  readonly openWindowsFromWsl?: (winPath: string, onLateFailure?: () => void) => Promise<DetachedHandoff | void>;
  readonly openMac?: (dirPath: string) => Promise<string>;
  /** Rejects when the Linux helper fails (spawn error or nonzero exit). */
  readonly openLinux?: (dirPath: string) => Promise<DetachedHandoff | void>;
}

export type OpenDirectoryFailureCode =
  | "invalid_path"
  | "not_found"
  | "not_directory"
  | "inaccessible"
  | "open_failed";

export type OpenDirectoryResult =
  | { readonly ok: true; readonly unconfirmed?: true }
  | {
      readonly ok: false;
      readonly code: OpenDirectoryFailureCode;
      readonly message: string;
    };

type StatFn = (targetPath: string) => Promise<{ isDirectory(): boolean }>;

interface PlatformOpeners {
  readonly getPlatform: () => NodeJS.Platform;
  readonly isWsl: () => boolean;
  readonly wslPathToWindows: (linuxPath: string) => Promise<string | null>;
  readonly openWindows: (winPath: string) => Promise<string>;
  readonly openWindowsFromWsl: (winPath: string, onLateFailure?: () => void) => Promise<DetachedHandoff | void>;
  readonly openMac: (dirPath: string) => Promise<string>;
  readonly openLinux: (dirPath: string) => Promise<DetachedHandoff | void>;
}

function isAbsolutePath(targetPath: string): boolean {
  // POSIX (/...), Windows drive (C:\ or C:/), and UNC (\\server\...).
  return (
    targetPath.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(targetPath) ||
    targetPath.startsWith("\\\\")
  );
}

/**
 * A stat failure is "missing" only when the OS says so (ENOENT / ENOTDIR);
 * a permission or I/O failure means the folder EXISTS but cannot be used —
 * a different user-facing message (TODO-08).
 */
function isMissingPathError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Validation + stat (FR-04.2/04.3) — null means "proceed to open". */
async function validateDirectory(
  dirPath: string,
  stat: StatFn
): Promise<OpenDirectoryResult | null> {
  // Defense in depth: the caller resolves this path from the DB, never from
  // the renderer, but a relative or traversing path is still rejected.
  if (
    !dirPath ||
    !isAbsolutePath(dirPath) ||
    dirPath.split(/[\\/]/).includes("..")
  ) {
    return {
      ok: false,
      code: "invalid_path",
      message: "Project folder path is invalid.",
    };
  }
  let stats: { isDirectory(): boolean };
  try {
    stats = await stat(dirPath);
  } catch (err) {
    return isMissingPathError(err)
      ? {
          ok: false,
          code: "not_found",
          message: "Project folder not found on disk.",
        }
      : {
          ok: false,
          code: "inaccessible",
          message: "Project folder could not be accessed on disk.",
        };
  }
  if (!stats.isDirectory()) {
    return {
      ok: false,
      code: "not_directory",
      message: "Project path is not a folder.",
    };
  }
  return null;
}

/**
 * Missing translation or failed handoff falls through to Linux. An
 * unconfirmed handoff still falls back if the helper later reports failure.
 */
async function tryWindowsHostFromWsl(
  dirPath: string,
  deps: PlatformOpeners
): Promise<DetachedHandoff | null> {
  let winPath: string | null;
  try {
    winPath = await deps.wslPathToWindows(dirPath);
  } catch {
    // A translation that failed outright is "no translation" — fall through.
    return null;
  }
  if (!winPath) return null;
  try {
    return await deps.openWindowsFromWsl(winPath, () => {
      void Promise.resolve().then(() => deps.openLinux(dirPath)).catch(() => undefined);
    }) ?? "opened";
  } catch {
    return null;
  }
}

async function openByPlatform(
  dirPath: string,
  deps: PlatformOpeners
): Promise<string> {
  const targetPlatform = deps.getPlatform();
  if (targetPlatform === "win32") {
    // shell.openPath opens Windows File Explorer directly at the folder; a
    // failed association falls back to the protocol handler with a real result.
    return deps.openWindows(dirPath);
  }
  if (targetPlatform === "darwin") {
    return deps.openMac(dirPath);
  }
  if (deps.isWsl()) {
    // Electron is a Linux process under WSL: hand the translated path to the
    // Windows host. No translation OR a host opener that rejects it falls
    // through to the Linux opener, which reports its own real result.
    const handedOff = await tryWindowsHostFromWsl(dirPath, deps);
    if (handedOff) return handedOff === "opened" ? "" : UNCONFIRMED_HANDOFF;
  }
  // Native Linux: shell.openPath blocks the Electron main process on
  // system("xdg-open ..."), so spawn detached instead — but watch the exit.
  const result = await deps.openLinux(dirPath);
  return result === UNCONFIRMED_HANDOFF ? result : "";
}

function resolveOpeners(deps: OpenDirectoryDeps): PlatformOpeners {
  return {
    getPlatform: deps.getPlatform ?? platform,
    isWsl: deps.isWsl ?? isWsl,
    wslPathToWindows: deps.wslPathToWindows ?? wslPathToWindows,
    openWindows: deps.openWindows ?? openWindowsFileChecked,
    openWindowsFromWsl: deps.openWindowsFromWsl ??
      ((winPath: string, onLateFailure?: () => void): Promise<DetachedHandoff> =>
        openWindowsFileFromWslChecked(winPath, undefined, undefined, onLateFailure)),
    openMac: deps.openMac ?? openMacFile,
    openLinux:
      deps.openLinux ??
      ((linuxPath: string): Promise<DetachedHandoff> =>
        launchDetachedProcessChecked("xdg-open", [linuxPath])),
  };
}

export async function openDirectoryInExplorer(
  dirPath: string,
  deps: OpenDirectoryDeps = {}
): Promise<OpenDirectoryResult> {
  const stat: StatFn =
    deps.stat ??
    ((targetPath: string): Promise<{ isDirectory(): boolean }> =>
      fs.stat(targetPath));
  const failure = await validateDirectory(dirPath, stat);
  if (failure) return failure;
  try {
    const opened = await openByPlatform(dirPath, resolveOpeners(deps));
    if (opened === UNCONFIRMED_HANDOFF) return { ok: true, unconfirmed: true };
    if (opened) return { ok: false, code: "open_failed", message: opened };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      code: "open_failed",
      message:
        err instanceof Error ? err.message : "Could not open project folder.",
    };
  }
}
