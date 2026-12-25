/**
 * macOS uses a non-blocking sheet only when dialog.showMessageBox is given a
 * visible parent BrowserWindow. A missing or hidden parent falls back to
 * NSAlert runModal, which occupies the main thread and stalls renderer IPC
 * while the window is already on screen.
 */
export interface CrashPromptWindowLike {
  isDestroyed: () => boolean;
  isVisible: () => boolean;
}

export function resolveCrashPromptParentWindow<
  T extends CrashPromptWindowLike,
>(win: T | null | undefined): T | null {
  if (!win) {
    return null;
  }
  if (win.isDestroyed()) {
    return null;
  }
  if (!win.isVisible()) {
    return null;
  }
  return win;
}
