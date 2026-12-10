/**
 * Show a headed Chrome window that was launched hidden or off-screen.
 *
 * @puppeteer/browsers always spawns Chrome with `windowsHide: true`. On
 * Windows that sets STARTF_USESHOWWINDOW / SW_HIDE, so the browser window
 * can exist with no taskbar button. `Browser.setWindowBounds` of an
 * already-"normal" window does not unhide it, so the reveal also restores
 * through minimized → normal and, on Windows, ShowWindow on the Chrome pid.
 * Focus (`Page.bringToFront` plus SW_RESTORE) is only used when the user
 * is taking over ("Open browser" or a handoff).
 */

import { spawnSync } from "node:child_process";

export interface BrowserCdpSessionLike {
  send(
    method: string,
    params?: Record<string, unknown>
  ): Promise<unknown>;
  detach(): Promise<void>;
}

export interface RevealablePage {
  bringToFront(): Promise<void>;
  createCDPSession?: () => Promise<BrowserCdpSessionLike>;
}

export type OsWindowReveal = (pid: number, focus: boolean) => boolean;

export interface RevealWindowOptions {
  readonly focus: boolean;
  /** Chrome browser-process pid. Omitted for fakes and non-Windows. */
  readonly browserPid?: number;
  /** Test double. Production passes {@link revealWindowsProcessWindow}. */
  readonly osReveal?: OsWindowReveal;
}

const VISIBLE_BOUNDS = {
  left: 48,
  top: 48,
  width: 1200,
  height: 800,
} as const;

export async function revealManagedBrowserWindow(
  page: RevealablePage,
  options: RevealWindowOptions
): Promise<boolean> {
  const cdpShown = await restoreThroughPageSession(page);
  const osShown = revealThroughOperatingSystem(options);
  if (!options.focus) {
    return cdpShown || osShown;
  }
  const focused = await focusPage(page);
  return focused || cdpShown || osShown;
}

async function restoreThroughPageSession(
  page: RevealablePage
): Promise<boolean> {
  if (!page.createCDPSession) {
    return false;
  }
  let session: BrowserCdpSessionLike | null = null;
  try {
    session = await page.createCDPSession();
    const windowId = readWindowId(
      await session.send("Browser.getWindowForTarget")
    );
    if (windowId === null) {
      return false;
    }
    // A hidden window is often already "normal". Minimize then restore
    // forces Chrome to create a visible HWND.
    await session.send("Browser.setWindowBounds", {
      windowId,
      bounds: { windowState: "minimized" },
    });
    await session.send("Browser.setWindowBounds", {
      windowId,
      bounds: { windowState: "normal", ...VISIBLE_BOUNDS },
    });
    return true;
  } catch {
    return false;
  } finally {
    if (session) {
      await session.detach().catch(() => undefined);
    }
  }
}

function readWindowId(raw: unknown): number | null {
  if (!raw || typeof raw !== "object" || !("windowId" in raw)) {
    return null;
  }
  const windowId = (raw as { windowId?: unknown }).windowId;
  return typeof windowId === "number" ? windowId : null;
}

async function focusPage(page: RevealablePage): Promise<boolean> {
  try {
    await page.bringToFront();
    return true;
  } catch {
    return false;
  }
}

function revealThroughOperatingSystem(options: RevealWindowOptions): boolean {
  const pid = options.browserPid;
  const reveal = options.osReveal;
  if (pid === undefined || !reveal) {
    return false;
  }
  try {
    return reveal(pid, options.focus);
  } catch {
    return false;
  }
}

/** Show Chrome's top-level windows. Returns false when no window was found. */
export function revealWindowsProcessWindow(
  pid: number,
  focus: boolean
): boolean {
  if (process.platform !== "win32") {
    return false;
  }
  const script = windowsRevealScript(pid, focus);
  if (script === null) {
    return false;
  }
  try {
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        script,
      ],
      { encoding: "utf8", timeout: 8_000, windowsHide: true }
    );
    if (result.error || result.status !== 0) {
      return false;
    }
    const count = Number.parseInt((result.stdout ?? "").trim(), 10);
    return Number.isFinite(count) && count > 0;
  } catch {
    return false;
  }
}

/**
 * PowerShell that ShowWindow's top-level windows owned by `pid`, and only
 * when that process is Chrome. The pid is interpolated only after it is
 * checked to be a positive integer.
 */
export function windowsRevealScript(
  pid: number,
  focus: boolean
): string | null {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }
  const showCmd = focus ? 9 : 4;
  const focusFlag = focus ? 1 : 0;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$proc = Get-Process -Id ${pid} -ErrorAction SilentlyContinue`,
    "if ($null -eq $proc -or ($proc.ProcessName -ne 'chrome' -and $proc.ProcessName -ne 'chromium')) { Write-Output 0; exit 0 }",
    "Add-Type -TypeDefinition @'",
    "using System;",
    "using System.Runtime.InteropServices;",
    "public static class AiFetchlyWindowReveal {",
    "  [DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);",
    "  [DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd);",
    "  [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);",
    "  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);",
    "  [DllImport(\"user32.dll\")] public static extern bool EnumWindows(EnumProc lpEnumFunc, IntPtr lParam);",
    "  [DllImport(\"user32.dll\")] public static extern int GetWindowTextLength(IntPtr hWnd);",
    "  public static uint TargetPid; public static int Cmd; public static int Focus; public static int Count;",
    "  public static bool OnWindow(IntPtr h, IntPtr l) {",
    "    uint owner; GetWindowThreadProcessId(h, out owner);",
    "    if (owner == TargetPid && GetWindowTextLength(h) > 0) {",
    "      ShowWindow(h, Cmd); if (Focus != 0) { SetForegroundWindow(h); } Count++;",
    "    }",
    "    return true;",
    "  }",
    "  public static int Reveal(uint pid, int cmd, int focus) {",
    "    TargetPid = pid; Cmd = cmd; Focus = focus; Count = 0;",
    "    EnumWindows(OnWindow, IntPtr.Zero); return Count;",
    "  }",
    "}",
    "'@",
    `Write-Output ([AiFetchlyWindowReveal]::Reveal(${pid}, ${showCmd}, ${focusFlag}))`,
  ].join("\n");
}
