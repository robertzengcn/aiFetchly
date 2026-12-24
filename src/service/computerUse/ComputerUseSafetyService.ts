/**
 * Computer Use safety controls (design §10.5.3, CU-SESSION-09/10).
 *
 * These checks live in the supervisor's dispatch path and run for every
 * session and every action, whatever the adapter or skill text says
 * (decision 13):
 *
 *  - Own-window rejection: a resolved point inside ANY visible AiFetchly
 *    window (main, strip, overlay, dialogs, consent prompts) is rejected
 *    with `own_window`; keyboard input is refused while an AiFetchly window
 *    has focus. This stops the agent approving its own prompts or typing
 *    into AI Chat.
 *  - Elevated-window rejection and host-elevation refusal delegate to
 *    ComputerUseElevationService.
 *  - Stop-hotkey chord actions are refused so injected keystrokes cannot
 *    trigger (or be confused with) the stop hotkey.
 *  - Strip masking: the control strip's screen rectangle is converted into
 *    capture pixels and excluded from every observation used for grounding
 *    or planning (capture exclusion is best-effort; masking is the
 *    guarantee).
 */
import {
  type ComputerUseActionRequest,
  type ComputerUseWindowInfo as ComputerUseTargetWindowInfo,
  type ComputerUseRect,
  type ComputerUseResolvedTarget,
  type ComputerUseSafetyController,
  type ComputerUseSafetyVerdict,
} from "@/entityTypes/computerUseTypes";
import type { CaptureToExecutorTransform } from "@/service/computerUse/ComputerUseCoordinateTransforms";
import { mapCaptureToExecutor } from "@/service/computerUse/ComputerUseCoordinateTransforms";
import type { ComputerUseElevationService } from "@/service/computerUse/ComputerUseElevationService";
import type { ComputerUseStopHotkeyService } from "@/service/computerUse/ComputerUseStopHotkeyService";

const POINTER_ACTIONS = new Set([
  "click",
  "double_click",
  "right_click",
  "move_pointer",
  "drag",
  "scroll",
]);
const KEYBOARD_ACTIONS = new Set(["type_text", "key", "hotkey"]);

/** Pure point-in-rect test with an inclusive edge margin of 0. */
export function pointInRect(
  x: number,
  y: number,
  rect: ComputerUseRect
): boolean {
  return (
    x >= rect.x &&
    x <= rect.x + rect.width &&
    y >= rect.y &&
    y <= rect.y + rect.height
  );
}

/**
 * Providers injected from the Electron main process; each is trivially
 * fakeable in tests. Window bounds arrive ALREADY converted from DIP to
 * physical screen pixels (screen.dipToScreenRect) by the provider.
 */
export interface ComputerUseSafetyProviders {
  /** Visible AiFetchly window rects in physical screen pixels. */
  ownWindowScreenRects(): ComputerUseRect[];
  /**
   * Foreground window id, or null when unknown (audit A05): keyboard input
   * is refused when the foreground is provably neither the target nor
   * unknown — typing into a third app is a focus/scope violation.
   */
  foregroundWindowId?(): string | null;
  /** Whether an AiFetchly window currently has keyboard focus. */
  ownWindowFocused(): boolean;
  /** Target process id for elevation checks. */
  targetProcessId(): number | null;
  /** Elevation service (required). */
  elevation: ComputerUseElevationService;
  /** Stop-hotkey service for chord refusal (optional). */
  stopHotkey?: ComputerUseStopHotkeyService;
  /** AiFetchly's process set (app.getAppMetrics() pids, refreshed often). */
  ownProcessIds?: ReadonlySet<number>;
  /** Per-session capture→executor transform provider. */
  captureToExecutorFor?(sessionId: string): CaptureToExecutorTransform | null;
  /**
   * Audit R04: optional final native hit-ownership probe (backend `window_at_point`)
   * in physical executor screen coordinates. Checked for source and drag destination.
   */
  hitOwnerAtPoint?(point: { readonly x: number; readonly y: number }): Promise<{
    readonly windowHandle?: string;
    readonly processId: number;
    readonly isOwnProcess?: boolean;
  } | null>;
}

export class ComputerUseSafetyService implements ComputerUseSafetyController {
  private readonly providers: ComputerUseSafetyProviders;

  constructor(providers: ComputerUseSafetyProviders) {
    this.providers = providers;
  }

  /**
   * Session-start gate (audit A05): host elevation refuses the session
   * outright; a target owned by AiFetchly's own process set is rejected
   * (the picker must never list own windows, and a raced selection loses).
   */
  async preStartCheck(
    target: ComputerUseTargetWindowInfo
  ): Promise<ComputerUseSafetyVerdict> {
    try {
      await this.providers.elevation.assertHostNotElevated();
    } catch {
      return {
        allowed: false,
        errorCode: "host_elevated",
        reason: "AiFetchly is elevated or its integrity level is unverifiable",
      };
    }
    if (this.isOwnProcess(target.processId)) {
      return {
        allowed: false,
        errorCode: "own_window",
        reason: "Target window belongs to AiFetchly's own process set",
      };
    }
    // Audit F02: an ELEVATED target is refused at selection, not at dispatch.
    try {
      await this.providers.elevation.assertTargetNotElevated(target.processId);
    } catch {
      return {
        allowed: false,
        errorCode: "elevated_window",
        reason: "Target runs above AiFetchly's integrity level or is unverifiable",
      };
    }
    return { allowed: true };
  }

  /** Full pre-dispatch verdict (design §10.5.3 + audit F02/R04 scope rules). */
  async preDispatchCheck(input: {
    sessionId: string;
    generation: number;
    request: ComputerUseActionRequest;
    target: ComputerUseResolvedTarget;
    destinationTarget?: ComputerUseResolvedTarget;
    targetWindowId: string;
  }): Promise<ComputerUseSafetyVerdict> {
    const { request, target } = input;

    // Hotkey-chord refusal (§10.5.1).
    if (this.providers.stopHotkey?.isActionForbidden(request)) {
      return {
        allowed: false,
        errorCode: "permission_denied",
        reason: "action chord matches the stop hotkey",
      };
    }

    // Elevation: unknown integrity fails closed (§10.5.4), including a
    // MISSING pid — an unidentifiable target is not provably safe (audit A05).
    const targetPid = this.providers.targetProcessId();
    if (
      targetPid === null ||
      (await this.providers.elevation.isTargetElevatedOrUnknown(targetPid))
    ) {
      return {
        allowed: false,
        errorCode: "elevated_window",
        reason: "target identity or integrity level could not be verified",
      };
    }

    // Audit R04: validate focused window for ALL input (keyboard AND pointer)
    // so input never fires while AiFetchly or a foreign application has focus.
    if (KEYBOARD_ACTIONS.has(request.actionKind) || POINTER_ACTIONS.has(request.actionKind)) {
      const focusVerdict = this.checkFocusedWindow(input.targetWindowId);
      if (focusVerdict) return focusVerdict;
    }

    if (KEYBOARD_ACTIONS.has(request.actionKind)) {
      return { allowed: true };
    }

    if (POINTER_ACTIONS.has(request.actionKind)) {
      const transform = this.providers.captureToExecutorFor?.(input.sessionId);
      if (!transform) {
        // Fail closed: without the adapter geometry we cannot prove the
        // point avoids AiFetchly's own windows.
        return {
          allowed: false,
          errorCode: "coordinates_invalid",
          reason: "no capture→executor transform available for the session",
        };
      }
      const sourcePoint = request.point ?? target.capturePoint;
      const sourceVerdict = await this.checkPointerEndpoint(
        mapCaptureToExecutor(transform, sourcePoint),
        targetPid,
        "source"
      );
      if (sourceVerdict) return sourceVerdict;

      if (request.actionKind === "drag") {
        if (!input.destinationTarget) {
          return {
            allowed: false,
            errorCode: "coordinates_invalid",
            reason: "drag requires a resolved destination target for safety validation",
          };
        }
        const destVerdict = await this.checkPointerEndpoint(
          mapCaptureToExecutor(transform, input.destinationTarget.capturePoint),
          targetPid,
          "destination"
        );
        if (destVerdict) return destVerdict;
      }
      return { allowed: true };
    }

    // Unknown action kinds are never allowed by default.
    return {
      allowed: false,
      errorCode: "unsupported_target",
      reason: `unknown action kind ${request.actionKind}`,
    };
  }

  private checkFocusedWindow(targetWindowId: string): ComputerUseSafetyVerdict | null {
    if (this.providers.ownWindowFocused()) {
      return {
        allowed: false,
        errorCode: "own_window",
        reason: "an AiFetchly window has keyboard focus",
      };
    }
    if (!this.providers.foregroundWindowId) {
      return {
        allowed: false,
        errorCode: "unsupported_target",
        reason: "no foreground provider is configured; refusing input",
      };
    }
    const foreground = this.providers.foregroundWindowId();
    if (foreground !== targetWindowId) {
      return {
        allowed: false,
        errorCode: "unsupported_target",
        reason:
          foreground === null
            ? "focused window could not be verified; refusing input"
            : "another application has focus",
      };
    }
    return null;
  }

  private async checkPointerEndpoint(
    executorPoint: { readonly x: number; readonly y: number },
    targetPid: number,
    label: "source" | "destination"
  ): Promise<ComputerUseSafetyVerdict | null> {
    for (const rect of this.providers.ownWindowScreenRects()) {
      if (pointInRect(executorPoint.x, executorPoint.y, rect)) {
        return {
          allowed: false,
          errorCode: "own_window",
          reason: `resolved ${label} point lands on an AiFetchly window`,
        };
      }
    }
    if (this.providers.hitOwnerAtPoint) {
      let hit: { readonly windowHandle?: string; readonly processId: number; readonly isOwnProcess?: boolean } | null;
      try {
        hit = await this.providers.hitOwnerAtPoint(executorPoint);
      } catch {
        return {
          allowed: false,
          errorCode: "unsupported_target",
          reason: `native hit ownership could not be verified for ${label} point`,
        };
      }
      if (!hit) {
        return {
          allowed: false,
          errorCode: "unsupported_target",
          reason: `no target window owns ${label} point`,
        };
      }
      if (hit.isOwnProcess === true || this.isOwnProcess(hit.processId)) {
        return {
          allowed: false,
          errorCode: "own_window",
          reason: `native hit ownership for ${label} point belongs to AiFetchly`,
        };
      }
      if (hit.processId !== targetPid) {
        return {
          allowed: false,
          errorCode: "unsupported_target",
          reason: `native hit ownership for ${label} point belongs to another process`,
        };
      }
    }
    return null;
  }

  /**
   * Target-picker filtering: remove windows owned by AiFetchly's process
   * set (CU-SESSION-10; the picker lists no AiFetchly windows).
   */
  filterSelectableWindows<T extends { processId: number }>(
    windows: readonly T[]
  ): T[] {
    return windows.filter((w) => !this.isOwnProcess(w.processId));
  }

  isOwnProcess(processId: number): boolean {
    return this.providers.ownProcessIds?.has(processId) ?? false;
  }

  /**
   * Compute the strip's rectangle in capture pixels for masking. Returns
   * null when the strip lies entirely outside the capture.
   */
  static stripMaskRect(
    capture: { width: number; height: number },
    captureToExecutor: CaptureToExecutorTransform,
    stripScreenRect: ComputerUseRect
  ): ComputerUseRect | null {
    // Invert the executor mapping: capture = (screen - origin) / scale.
    const x1 = (stripScreenRect.x - captureToExecutor.originX) / captureToExecutor.scaleX;
    const y1 = (stripScreenRect.y - captureToExecutor.originY) / captureToExecutor.scaleY;
    const x2 =
      (stripScreenRect.x + stripScreenRect.width - captureToExecutor.originX) /
      captureToExecutor.scaleX;
    const y2 =
      (stripScreenRect.y + stripScreenRect.height - captureToExecutor.originY) /
      captureToExecutor.scaleY;
    const left = Math.max(0, Math.floor(x1));
    const top = Math.max(0, Math.floor(y1));
    const right = Math.min(capture.width, Math.ceil(x2));
    const bottom = Math.min(capture.height, Math.ceil(y2));
    if (right <= left || bottom <= top) return null;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }
}
