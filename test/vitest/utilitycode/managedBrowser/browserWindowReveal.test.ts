import { describe, expect, it } from "vitest";
import {
  revealManagedBrowserWindow,
  windowsRevealScript,
  type BrowserCdpSessionLike,
} from "@/childprocess/managed-browser/BrowserWindowReveal";

describe("revealManagedBrowserWindow", () => {
  it("restores a normal window without focusing on launch", async () => {
    const calls: string[] = [];
    const session: BrowserCdpSessionLike = {
      send: async (method, params) => {
        calls.push(`${method}:${JSON.stringify(params ?? {})}`);
        if (method === "Browser.getWindowForTarget") {
          return { windowId: 7, bounds: { windowState: "normal" } };
        }
        return {};
      },
      detach: async () => {
        calls.push("detach");
      },
    };
    let focused = false;
    const shown = await revealManagedBrowserWindow(
      {
        bringToFront: async () => {
          focused = true;
        },
        createCDPSession: async () => session,
      },
      { focus: false }
    );
    expect(shown).toBe(true);
    expect(focused).toBe(false);
    expect(calls).toContain(
      'Browser.setWindowBounds:{"windowId":7,"bounds":{"windowState":"minimized"}}'
    );
    expect(calls).toContain(
      'Browser.setWindowBounds:{"windowId":7,"bounds":{"windowState":"normal","left":48,"top":48,"width":1200,"height":800}}'
    );
    expect(calls).toContain("detach");
  });

  it("brings the window forward when the user asks to open the browser", async () => {
    let focused = false;
    const shown = await revealManagedBrowserWindow(
      {
        bringToFront: async () => {
          focused = true;
        },
        createCDPSession: async () => ({
          send: async (method: string): Promise<unknown> =>
            method === "Browser.getWindowForTarget" ? { windowId: 3 } : {},
          detach: async (): Promise<void> => undefined,
        }),
      },
      { focus: true }
    );
    expect(shown).toBe(true);
    expect(focused).toBe(true);
  });

  it("still reports focus when CDP cannot see a window id", async () => {
    let focused = false;
    const shown = await revealManagedBrowserWindow(
      {
        bringToFront: async () => {
          focused = true;
        },
        createCDPSession: async () => ({
          send: async (): Promise<unknown> => {
            throw new Error("no window");
          },
          detach: async (): Promise<void> => undefined,
        }),
      },
      { focus: true }
    );
    expect(shown).toBe(true);
    expect(focused).toBe(true);
  });

  it("asks the operating system to unhide Chrome when CDP cannot", async () => {
    const revealed: Array<{ pid: number; focus: boolean }> = [];
    const shown = await revealManagedBrowserWindow(
      {
        bringToFront: async (): Promise<void> => undefined,
        createCDPSession: async (): Promise<BrowserCdpSessionLike> => ({
          send: async (): Promise<unknown> => {
            throw new Error("no window");
          },
          detach: async (): Promise<void> => undefined,
        }),
      },
      {
        focus: false,
        browserPid: 4242,
        osReveal: (pid, focus): boolean => {
          revealed.push({ pid, focus });
          return true;
        },
      }
    );
    expect(shown).toBe(true);
    expect(revealed).toEqual([{ pid: 4242, focus: false }]);
  });

  it("builds a windows reveal script only for a real process id", () => {
    const hidden = windowsRevealScript(4242, false);
    expect(hidden).toContain("Reveal(4242, 4, 0)");
    expect(hidden).toContain("ProcessName -ne 'chrome'");
    const raised = windowsRevealScript(99, true);
    expect(raised).toContain("Reveal(99, 9, 1)");
    expect(windowsRevealScript(0, true)).toBeNull();
    expect(windowsRevealScript(1.5, false)).toBeNull();
  });
});
