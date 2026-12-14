/**
 * Computer Use control strip & click-through target outline manager
 * (T03; CU-SESSION-08/09/13; design §10.5.2).
 *
 * Manages the always-on-top non-focusable control strip and the click-through
 * target outline window without importing Electron directly (the BrowserWindow
 * factory is injected by the main-process composition).
 *
 * Guarantees:
 *  - Control strip is `focusable: false`, `alwaysOnTop: true`, `skipTaskbar: true`.
 *  - Target outline is `focusable: false`, `transparent: true`, `alwaysOnTop: true`,
 *    and click-through (`setIgnoreMouseEvents(true)`).
 *  - Native capture exclusion (`setContentProtection(true)`) is applied to both
 *    windows; whether native exclusion succeeded is reported explicitly, and
 *    `getMaskRectsInCapture(...)` ALWAYS computes fallback capture-pixel mask
 *    rectangles via `ComputerUseSafetyService.stripMaskRect` so the strip can
 *    never leak into grounding or planner captures.
 */
import type {
  ComputerUseRect,
  ComputerUseSessionSummary,
} from "@/entityTypes/computerUseTypes";
import type { CaptureToExecutorTransform } from "@/service/computerUse/ComputerUseCoordinateTransforms";
import { ComputerUseSafetyService } from "@/service/computerUse/ComputerUseSafetyService";
import type { ComputerUseMeasurementService } from "@/service/computerUse/ComputerUseMeasurementService";

export interface OverlayWindowSpec {
  readonly role: "control_strip" | "target_outline";
  readonly bounds: ComputerUseRect;
  readonly focusable: false;
  readonly alwaysOnTop: true;
  readonly skipTaskbar: true;
  readonly transparent: boolean;
}

export interface OverlayWindowHandle {
  setContentProtection(enable: boolean): void;
  setIgnoreMouseEvents(ignore: boolean): void;
  setBounds(bounds: ComputerUseRect): void;
  getBounds(): ComputerUseRect;
  showInactive(): void;
  hide(): void;
  destroy(): void;
  isDestroyed(): boolean;
}

export interface ControlOverlayStatus {
  readonly visible: boolean;
  readonly sessionId: string | null;
  readonly nativeCaptureExclusionActive: boolean;
  readonly fallbackPixelMaskRequired: boolean;
}

const DEFAULT_STRIP_WIDTH = 420;
const DEFAULT_STRIP_HEIGHT = 48;

export class ComputerUseControlOverlayManager {
  private strip: OverlayWindowHandle | null = null;
  private outline: OverlayWindowHandle | null = null;
  private activeSessionId: string | null = null;
  private nativeExclusionActive = false;

  constructor(
    private readonly deps: {
      readonly createWindow: (spec: OverlayWindowSpec) => OverlayWindowHandle;
      readonly measurements?: ComputerUseMeasurementService;
    }
  ) {}

  /** Show or update the non-focusable strip and click-through outline for a live session. */
  showForSession(summary: ComputerUseSessionSummary): ControlOverlayStatus {
    const span = this.deps.measurements?.begin("overlay_display_ms", summary.sessionId);
    const targetBounds: ComputerUseRect = summary.targetWindow?.bounds ?? {
      x: 0,
      y: 0,
      width: 800,
      height: 600,
    };
    const stripBounds: ComputerUseRect = {
      x: Math.max(0, targetBounds.x + Math.round((targetBounds.width - DEFAULT_STRIP_WIDTH) / 2)),
      y: Math.max(0, targetBounds.y + 8),
      width: DEFAULT_STRIP_WIDTH,
      height: DEFAULT_STRIP_HEIGHT,
    };

    if (!this.strip || this.strip.isDestroyed()) {
      this.strip = this.deps.createWindow({
        role: "control_strip",
        bounds: stripBounds,
        focusable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        transparent: false,
      });
    } else {
      this.strip.setBounds(stripBounds);
    }

    if (!this.outline || this.outline.isDestroyed()) {
      this.outline = this.deps.createWindow({
        role: "target_outline",
        bounds: targetBounds,
        focusable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        transparent: true,
      });
    } else {
      this.outline.setBounds(targetBounds);
    }
    this.outline.setIgnoreMouseEvents(true);

    // Best-effort native capture exclusion; fallback pixel masking always stays available.
    const stripProtected = this.tryEnableContentProtection(this.strip);
    const outlineProtected = this.tryEnableContentProtection(this.outline);
    this.nativeExclusionActive = stripProtected && outlineProtected;

    this.outline.showInactive();
    this.strip.showInactive();
    this.activeSessionId = summary.sessionId;
    span?.end();

    return this.status();
  }

  /** Hide both overlay windows (called on Stop / session termination). */
  hide(): ControlOverlayStatus {
    if (this.strip && !this.strip.isDestroyed()) this.strip.hide();
    if (this.outline && !this.outline.isDestroyed()) this.outline.hide();
    this.activeSessionId = null;
    return this.status();
  }

  /** Destroy overlay windows on app shutdown. */
  dispose(): void {
    if (this.strip && !this.strip.isDestroyed()) this.strip.destroy();
    if (this.outline && !this.outline.isDestroyed()) this.outline.destroy();
    this.strip = null;
    this.outline = null;
    this.activeSessionId = null;
    this.nativeExclusionActive = false;
  }

  status(): ControlOverlayStatus {
    const visible = this.activeSessionId !== null;
    return {
      visible,
      sessionId: this.activeSessionId,
      nativeCaptureExclusionActive: this.nativeExclusionActive,
      fallbackPixelMaskRequired: !this.nativeExclusionActive,
    };
  }

  /** Screen rectangles of visible overlays (feeds own-window safety exclusion). */
  getOverlayScreenRects(): ComputerUseRect[] {
    if (this.activeSessionId === null) return [];
    const rects: ComputerUseRect[] = [];
    if (this.strip && !this.strip.isDestroyed()) {
      rects.push(this.strip.getBounds());
    }
    return rects;
  }

  /**
   * Compute capture-pixel rectangles that must be masked before grounding or
   * planner attachment (design §10.5.2 fallback pixel-masking guarantee).
   */
  getMaskRectsInCapture(
    capture: { readonly width: number; readonly height: number },
    captureToExecutor: CaptureToExecutorTransform
  ): ComputerUseRect[] {
    const out: ComputerUseRect[] = [];
    for (const screenRect of this.getOverlayScreenRects()) {
      const mask = ComputerUseSafetyService.stripMaskRect(capture, captureToExecutor, screenRect);
      if (mask) out.push(mask);
    }
    return out;
  }

  private tryEnableContentProtection(win: OverlayWindowHandle): boolean {
    try {
      win.setContentProtection(true);
      return true;
    } catch {
      return false;
    }
  }
}
