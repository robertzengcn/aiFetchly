/**
 * Show a headed Chrome window that was launched hidden or off-screen.
 *
 * @puppeteer/browsers always spawns Chrome with `windowsHide: true`. On
 * Windows that sets STARTF_USESHOWWINDOW / SW_HIDE, so the first browser
 * window can be created without a taskbar presence. CDP
 * `Browser.setWindowBounds({ windowState: "normal" })` is the supported
 * way to make that window visible. Focus (`Page.bringToFront`) is only
 * used when the user asked for it ("Open browser").
 */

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

export async function revealManagedBrowserWindow(
  page: RevealablePage,
  options: { readonly focus: boolean }
): Promise<boolean> {
  let shown = false;
  if (page.createCDPSession) {
    let session: BrowserCdpSessionLike | null = null;
    try {
      session = await page.createCDPSession();
      const raw = await session.send("Browser.getWindowForTarget");
      const windowId =
        raw && typeof raw === "object" && "windowId" in raw
          ? (raw as { windowId?: unknown }).windowId
          : undefined;
      if (typeof windowId === "number") {
        await session.send("Browser.setWindowBounds", {
          windowId,
          bounds: { windowState: "normal" },
        });
        shown = true;
      }
    } catch {
      shown = false;
    } finally {
      if (session) {
        await session.detach().catch(() => undefined);
      }
    }
  }
  if (!options.focus) {
    return shown;
  }
  try {
    await page.bringToFront();
    return true;
  } catch {
    return shown;
  }
}
