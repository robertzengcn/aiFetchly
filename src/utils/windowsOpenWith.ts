import { shell } from "electron";
import { spawn, type ChildProcess, type SpawnOptions } from "child_process";

/**
 * Open an AI-created file on Windows (and WSL→Windows) with the default
 * associated application, passing the file path through correctly.
 *
 * History / why this module exists:
 * 1. `OpenAs_RunnableDLL` is not exported by shell32.dll → "missing entry" alert.
 * 2. `rundll32 shell32.dll,OpenAs_RunDLL` often shows a chooser but never
 *    launches the selected app from Electron.
 * 3. PowerShell `Start-Process -Verb OpenAs` can launch the chosen app
 *    without handing off the file, so the user has to pick the file again
 *    inside the app.
 *
 * Correct approach on native Windows: Electron `shell.openPath`, which uses
 * the OS default file association and opens the file in that app. If Windows
 * cannot resolve that association, retry through FileProtocolHandler so it
 * can offer the system app chooser. Under WSL, use FileProtocolHandler
 * directly because Linux shell.openPath can remain pending indefinitely.
 *
 * Keep this logic centralized so guard tests can ban the broken OpenAs /
 * rundll32 patterns across `src/`.
 */

export type OpenWindowsFileFn = (windowsPath: string) => Promise<string>;

export type DetachedSpawnFn = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export const OPENER_EXIT_GRACE_MS = 5_000;
export const UNCONFIRMED_HANDOFF = "unconfirmed" as const;
export type DetachedHandoff = "opened" | typeof UNCONFIRMED_HANDOFF;

/** Watch for a confirmed handoff without blocking on long-running file managers. */
export function launchDetachedProcessChecked(
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
  spawnFn: DetachedSpawnFn = (spawnCommand, spawnArgs, spawnOptions) =>
    spawn(spawnCommand, [...spawnArgs], spawnOptions),
  graceMs: number = OPENER_EXIT_GRACE_MS,
  onLateFailure?: () => void
): Promise<DetachedHandoff> {
  return new Promise<DetachedHandoff>((resolve, reject) => {
    const proc = spawnFn(command, args, { ...options, detached: true, stdio: "ignore" });
    let finished = false;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      resolve(UNCONFIRMED_HANDOFF);
    }, graceMs);
    function finish(error?: Error): void {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (!error) resolve("opened");
      else if (timedOut) onLateFailure?.();
      else reject(error);
    }
    proc.on("error", finish);
    proc.once("spawn", () => proc.unref());
    proc.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      finish(code === 0 ? undefined : new Error(`${command} exited with ${signal ?? `code ${code}`}`));
    });
  });
}

/**
 * Start a detached process, but wait until Node confirms that it spawned.
 * This keeps asynchronous spawn errors inside the caller's promise instead of
 * letting an unhandled ChildProcess `error` event reach the main process.
 */
export function launchDetachedProcess(
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
  spawnFn: DetachedSpawnFn = (spawnCommand, spawnArgs, spawnOptions) =>
    spawn(spawnCommand, [...spawnArgs], spawnOptions)
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const proc = spawnFn(command, args, {
      ...options,
      detached: true,
      stdio: "ignore",
    });

    proc.on("error", reject);
    proc.once("spawn", () => {
      proc.unref();
      resolve();
    });
  });
}

/**
 * Open a Windows-native or UNC path with the default associated app.
 * Returns an empty string after either the default association or Windows'
 * protocol handler accepts the file-open request.
 */
export async function openWindowsFile(
  windowsPath: string,
  openPathFn: OpenWindowsFileFn = (p) => shell.openPath(p),
  fallbackSpawn?: DetachedSpawnFn
): Promise<string> {
  const errorMessage = await openPathFn(windowsPath);
  if (!errorMessage) {
    return "";
  }
  await openWindowsFileFromWsl(windowsPath, fallbackSpawn);
  return "";
}

/**
 * Open a Windows-native or UNC path through the Windows host from WSL.
 *
 * Electron is still a Linux process under WSL, so shell.openPath delegates to
 * xdg-open and can block indefinitely. FileProtocolHandler asks the Windows
 * shell to use the default file association without blocking Electron's IPC
 * response.
 */
export async function openWindowsFileFromWsl(
  windowsPath: string,
  spawnFn?: DetachedSpawnFn
): Promise<void> {
  await launchDetachedProcess(
    "rundll32.exe",
    ["url.dll,FileProtocolHandler", windowsPath],
    { windowsHide: true },
    spawnFn
  );
}

/** Request a Windows host handoff and watch for a confirmed exit. */
export async function openWindowsFileFromWslChecked(
  windowsPath: string,
  spawnFn?: DetachedSpawnFn,
  graceMs?: number,
  onLateFailure?: () => void
): Promise<DetachedHandoff> {
  return launchDetachedProcessChecked(
    "rundll32.exe",
    ["url.dll,FileProtocolHandler", windowsPath],
    { windowsHide: true },
    spawnFn,
    graceMs,
    onLateFailure
  );
}

export async function openWindowsFileChecked(
  windowsPath: string,
  openPathFn: OpenWindowsFileFn = (p) => shell.openPath(p),
  spawnFn?: DetachedSpawnFn,
  graceMs?: number
): Promise<string> {
  const errorMessage = await openPathFn(windowsPath);
  if (!errorMessage) return "";

  try {
    const handoff = await openWindowsFileFromWslChecked(windowsPath, spawnFn, graceMs);
    return handoff === "opened" ? "" : UNCONFIRMED_HANDOFF;
  } catch {
    return errorMessage;
  }
}

/**
 * @deprecated Prefer {@link openWindowsFile}. Kept as a stable alias for
 * existing call sites / tests that still use the older name.
 */
export async function openWindowsOpenWithDialog(
  windowsPath: string,
  openPathFn?: OpenWindowsFileFn
): Promise<string> {
  return openWindowsFile(windowsPath, openPathFn);
}
