import { describe, expect, it } from "vitest";
import {
  revealManagedBrowserWindow,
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
      'Browser.setWindowBounds:{"windowId":7,"bounds":{"windowState":"normal"}}'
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
});
