import { promises as fs } from "fs";
import { platform } from "os";
import { openMacFile } from "@/utils/macOpenWith";
import { isWsl, wslPathToWindows } from "@/utils/wslPath";
import {
  launchDetachedProcess,
  openWindowsFile,
  openWindowsFileFromWsl,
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
 */

export interface OpenDirectoryDeps {
  readonly stat?: (targetPath: string) => Promise<{ isDirectory(): boolean }>;
  readonly getPlatform?: () => NodeJS.Platform;
  readonly isWsl?: () => boolean;
  readonly wslPathToWindows?: (linuxPath: string) => string | null;
  readonly openWindows?: (winPath: string) => Promise<string>;
  readonly openWindowsFromWsl?: (winPath: string) => Promise<void>;
  readonly openMac?: (dirPath: string) => Promise<string>;
  readonly openLinux?: (dirPath: string) => Promise<void>;
}

export type OpenDirectoryFailureCode =
  | "invalid_path"
  | "not_found"
  | "not_directory"
  | "open_failed";

export type OpenDirectoryResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: OpenDirectoryFailureCode;
      readonly message: string;
    };

type StatFn = (targetPath: string) => Promise<{ isDirectory(): boolean }>;

interface PlatformOpeners {
  readonly getPlatform: () => NodeJS.Platform;
  readonly isWsl: () => boolean;
  readonly wslPathToWindows: (linuxPath: string) => string | null;
  readonly openWindows: (winPath: string) => Promise<string>;
  readonly openWindowsFromWsl: (winPath: string) => Promise<void>;
  readonly openMac: (dirPath: string) => Promise<string>;
  readonly openLinux: (dirPath: string) => Promise<void>;
}

function isAbsolutePath(targetPath: string): boolean {
  // POSIX (/...), Windows drive (C:\ or C:/), and UNC (\\server\...).
  return (
    targetPath.startsWith("/") ||
    /^[A-Za-z]:[\\/]/.test(targetPath) ||
    targetPath.startsWith("\\\\")
  );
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
  } catch {
    return {
      ok: false,
      code: "not_found",
      message: "Project folder not found on disk.",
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

async function openByPlatform(
  dirPath: string,
  deps: PlatformOpeners
): Promise<{ readonly errorMessage: string | null }> {
  const targetPlatform = deps.getPlatform();
  if (targetPlatform === "win32") {
    // shell.openPath opens Windows File Explorer directly at the folder.
    return { errorMessage: await deps.openWindows(dirPath) };
  }
  if (targetPlatform === "darwin") {
    return { errorMessage: await deps.openMac(dirPath) };
  }
  if (deps.isWsl()) {
    // Electron is a Linux process under WSL: hand the translated path to the
    // Windows host; fall through to xdg-open when translation fails.
    const winPath = deps.wslPathToWindows(dirPath);
    if (winPath) {
      await deps.openWindowsFromWsl(winPath);
      return { errorMessage: null };
    }
  }
  // Native Linux: shell.openPath blocks the Electron main process on
  // system("xdg-open ..."), so spawn detached instead.
  await deps.openLinux(dirPath);
  return { errorMessage: null };
}

function resolveOpeners(deps: OpenDirectoryDeps): PlatformOpeners {
  return {
    getPlatform: deps.getPlatform ?? platform,
    isWsl: deps.isWsl ?? isWsl,
    wslPathToWindows: deps.wslPathToWindows ?? wslPathToWindows,
    openWindows: deps.openWindows ?? openWindowsFile,
    openWindowsFromWsl: deps.openWindowsFromWsl ?? openWindowsFileFromWsl,
    openMac: deps.openMac ?? openMacFile,
    openLinux:
      deps.openLinux ??
      ((linuxPath: string): Promise<void> =>
        launchDetachedProcess("xdg-open", [linuxPath])),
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
    if (opened.errorMessage) {
      return { ok: false, code: "open_failed", message: opened.errorMessage };
    }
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
