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

/**
 * How long a launched helper gets to report a FAILURE exit before it is
 * assumed to be doing its job. Helpers that hand off to a file manager may
 * legitimately keep running (some desktop `xdg-open` implementations exec
 * the manager), so "still alive" is success; only a NONZERO exit inside the
 * grace window is a real failure (TODO-08).
 */
export const OPENER_EXIT_GRACE_MS = 1_500;

/**
 * Like {@link launchDetachedProcess}, but also watches the exit for a bounded
 * grace window: a helper that exits NONZERO inside it ("no method available",
 * a rejected protocol-handler path) rejects instead of being counted as
 * opened; one still running after it resolves. Never blocks longer than
 * `graceMs` and never leaves an `error` event unhandled.
 */
export function launchDetachedProcessChecked(
  command: string,
  args: readonly string[],
  options: SpawnOptions = {},
  spawnFn: DetachedSpawnFn = (spawnCommand, spawnArgs, spawnOptions) =>
    spawn(spawnCommand, [...spawnArgs], spawnOptions),
  graceMs: number = OPENER_EXIT_GRACE_MS
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const proc = spawnFn(command, args, {
      ...options,
      detached: true,
      stdio: "ignore",
    });
    let settled = false;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;
    const settle = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      if (graceTimer !== null) clearTimeout(graceTimer);
      outcome();
    };
    proc.on("error", (err: unknown) =>
      settle(() => reject(err instanceof Error ? err : new Error(String(err))))
    );
    proc.once("spawn", () => {
      proc.unref();
      graceTimer = setTimeout(() => settle(() => resolve()), graceMs);
    });
    proc.once("exit", (code: number | null) =>
      settle(() => {
        if (code === 0 || code === null) {
          resolve();
          return;
        }
        reject(new Error(`${command} exited with code ${code}`));
      })
    );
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

/**
 * TODO-08: the protocol-handler hand-off with a REAL result. Resolves only
 * when the helper spawned and did not exit nonzero inside the grace window;
 * rejects on a spawn error or a failure exit, so a rejected path is never
 * reported as opened.
 */
export async function openWindowsFileFromWslChecked(
  windowsPath: string,
  spawnFn?: DetachedSpawnFn,
  graceMs?: number
): Promise<void> {
  await launchDetachedProcessChecked(
    "rundll32.exe",
    ["url.dll,FileProtocolHandler", windowsPath],
    { windowsHide: true },
    spawnFn,
    graceMs
  );
}

/**
 * TODO-08: native-Windows open with a verified fallback. `shell.openPath`
 * reports an association failure as a string; the protocol-handler fallback
 * then either succeeds, keeps running (assumed shown), or fails — in which
 * case the ORIGINAL association error is reported instead of a clean "".
 */
export async function openWindowsFileChecked(
  windowsPath: string,
  openPathFn: OpenWindowsFileFn = (p) => shell.openPath(p),
  spawnFn?: DetachedSpawnFn,
  graceMs?: number
): Promise<string> {
  const errorMessage = await openPathFn(windowsPath);
  if (!errorMessage) {
    return "";
  }
  try {
    await openWindowsFileFromWslChecked(windowsPath, spawnFn, graceMs);
    return "";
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
