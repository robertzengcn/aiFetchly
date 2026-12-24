// test/vitest/main/service/computerUse/ComputerUseControlOverlayManager.test.ts
//
// T03 (CU-SESSION-08/09/13; design §10.5.2):
// - Control strip is always-on-top and non-focusable (`focusable: false`).
// - Target outline is click-through (`ignoreMouseEvents: true`) and non-focusable.
// - Native capture exclusion (`setContentProtection(true)`) is enabled on both
//   windows, and fallback capture-pixel masking (`getMaskRectsInCapture`) always
//   masks the strip rectangle even when native capture exclusion fails.
// - Overlay display latency is recorded in ComputerUseMeasurementService.
import { describe, it, expect } from "vitest";
import {
  ComputerUseControlOverlayManager,
  type OverlayWindowHandle,
  type OverlayWindowSpec,
} from "@/service/computerUse/ComputerUseControlOverlayManager";
import { ComputerUseMeasurementService } from "@/service/computerUse/ComputerUseMeasurementService";
import type { ComputerUseSessionSummary } from "@/entityTypes/computerUseTypes";

interface FakeWindow extends OverlayWindowHandle {
  readonly spec: OverlayWindowSpec;
  contentProtection: boolean;
  ignoreMouse: boolean;
  visible: boolean;
  destroyed: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}

function makeFactory(options: {
  failContentProtection?: boolean;
} = {}): { created: FakeWindow[]; createWindow: (spec: OverlayWindowSpec) => OverlayWindowHandle } {
  const created: FakeWindow[] = [];
  const createWindow = (spec: OverlayWindowSpec): OverlayWindowHandle => {
    const win: FakeWindow = {
      spec,
      contentProtection: false,
      ignoreMouse: false,
      visible: false,
      destroyed: false,
      bounds: { ...spec.bounds },
      setContentProtection: (enable: boolean) => {
        if (options.failContentProtection) {
          throw new Error("OS capture exclusion unavailable");
        }
        win.contentProtection = enable;
      },
      setIgnoreMouseEvents: (ignore: boolean) => {
        win.ignoreMouse = ignore;
      },
      setBounds: (rect) => {
        win.bounds = { ...rect };
      },
      getBounds: () => ({ ...win.bounds }),
      showInactive: () => {
        win.visible = true;
      },
      hide: () => {
        win.visible = false;
      },
      destroy: () => {
        win.destroyed = true;
        win.visible = false;
      },
      isDestroyed: () => win.destroyed,
    };
    created.push(win);
    return win;
  };
  return { created, createWindow };
}

const SUMMARY: ComputerUseSessionSummary = {
  sessionId: "cus_00000000-0000-4000-8000-000000000001",
  state: "READY",
  generation: 1,
  targetWindow: {
    windowId: "win-1",
    title: "Book1 - Excel",
    processName: "EXCEL.EXE",
    processId: 4321,
    bounds: { x: 100, y: 50, width: 1200, height: 800 },
  },
  plannerMode: "local_only",
  groundingModelRuntimeId: null,
  startedAt: 1_000,
  updatedAt: 1_000,
  stopHotkey: "Ctrl+Alt+Shift+S",
};

describe("T03: ComputerUseControlOverlayManager", () => {
  it("creates non-focusable always-on-top strip and click-through outline with native capture exclusion and latency tracking", () => {
    const { created, createWindow } = makeFactory();
    const metrics = new ComputerUseMeasurementService();
    const manager = new ComputerUseControlOverlayManager({ createWindow, measurements: metrics });

    const status = manager.showForSession(SUMMARY);
    expect(created).toHaveLength(2);
    const strip = created.find((w) => w.spec.role === "control_strip")!;
    const outline = created.find((w) => w.spec.role === "target_outline")!;

    expect(strip.spec).toMatchObject({ focusable: false, alwaysOnTop: true, skipTaskbar: true });
    expect(strip.contentProtection).toBe(true);
    expect(strip.visible).toBe(true);

    expect(outline.spec).toMatchObject({ focusable: false, alwaysOnTop: true, transparent: true });
    expect(outline.ignoreMouse).toBe(true);
    expect(outline.contentProtection).toBe(true);
    expect(outline.bounds).toEqual(SUMMARY.targetWindow!.bounds);
    expect(status.nativeCaptureExclusionActive).toBe(true);
    expect(metrics.snapshot().overlay_display_ms?.count).toBe(1);

    // Stopping hides and cleans up both windows.
    manager.hide();
    expect(strip.visible).toBe(false);
    expect(outline.visible).toBe(false);
    expect(manager.getOverlayScreenRects()).toEqual([]);
  });

  it("falls back to capture-pixel strip masking when native content protection is unavailable", () => {
    const { created, createWindow } = makeFactory({ failContentProtection: true });
    const manager = new ComputerUseControlOverlayManager({ createWindow });

    const status = manager.showForSession(SUMMARY);
    expect(status.nativeCaptureExclusionActive).toBe(false);
    expect(status.fallbackPixelMaskRequired).toBe(true);

    const strip = created.find((w) => w.spec.role === "control_strip")!;
    // Place the strip inside the target capture area [100..1300, 50..850] at 1x scale.
    strip.setBounds({ x: 200, y: 100, width: 320, height: 44 });
    const masks = manager.getMaskRectsInCapture(
      { width: 1200, height: 800 },
      { scaleX: 1, scaleY: 1, originX: 100, originY: 50 }
    );
    expect(masks).toEqual([{ x: 100, y: 50, width: 320, height: 44 }]);
  });
});
