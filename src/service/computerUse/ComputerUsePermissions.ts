/**
 * Independent Computer Use permissions (CU-PERM-02; design §12; T05).
 *
 * Capture, input, debug recording and remote image routing are FOUR separate
 * permissions. Each operation checks exactly the permissions it needs, so
 * turning off one never silently turns off (or leaves on) another:
 *
 *   capture     — observing the desktop (AI-gated: CU-PERM-01);
 *   input       — dispatching input (requires capture; off = locate-only);
 *   debug       — recording traces/captures locally;
 *   remoteImage — sending a target-window crop to the planner provider
 *                 (visual planner enabled AND consent current — audit B14).
 *
 * Electron-free; derived from settings plus the live AI gate and consent.
 */
import type { ComputerUseSettings } from "@/entityTypes/computerUseTypes";
import { isConsentCurrent, type PlannerProviderInfo } from "@/service/computerUse/ComputerUsePlannerConsent";
import { VISUAL_PLANNER_POLICY_REVISION } from "@/service/computerUse/ComputerUsePlannerConsent";

export type ComputerUsePermission = "capture" | "input" | "debug" | "remoteImage";

export interface ComputerUsePermissionState {
  readonly capture: boolean;
  readonly input: boolean;
  readonly debug: boolean;
  readonly remoteImage: boolean;
}

export interface PermissionVerdict {
  readonly ok: boolean;
  readonly code?: "ai_disabled" | "permission_denied";
  readonly reason?: string;
}

export function derivePermissionState(input: {
  readonly settings: ComputerUseSettings;
  readonly aiEnabled: boolean;
  readonly provider?: PlannerProviderInfo | null;
}): ComputerUsePermissionState {
  const { settings } = input;
  const capture = input.aiEnabled;
  // Input is independently switchable; without it the session is locate-only.
  const inputEnabled = settings.inputEnabled !== false;
  const consentCurrent =
    settings.visualPlannerEnabled &&
    isConsentCurrent(settings.visualPlannerConsent, input.provider ?? null, VISUAL_PLANNER_POLICY_REVISION);
  return {
    capture,
    input: capture && inputEnabled,
    debug: settings.debugCaptureEnabled,
    remoteImage: capture && consentCurrent,
  };
}

/** The permissions each public operation needs. */
export const OPERATION_PERMISSIONS: Readonly<Record<"observe" | "act" | "debug" | "attachImage", readonly ComputerUsePermission[]>> = {
  observe: ["capture"],
  act: ["capture", "input"],
  debug: ["debug"],
  attachImage: ["capture", "remoteImage"],
};

/** Check one operation's permissions independently; the first failure names it. */
export function evaluatePermission(
  state: ComputerUsePermissionState,
  operation: keyof typeof OPERATION_PERMISSIONS
): PermissionVerdict {
  for (const permission of OPERATION_PERMISSIONS[operation]) {
    if (!state[permission]) {
      // capture false is the AI gate; anything else is an independent denial.
      return permission === "capture"
        ? { ok: false, code: "ai_disabled", reason: "Desktop capture is not available while AI is disabled" }
        : { ok: false, code: "permission_denied", reason: `Computer Use permission '${permission}' is off for this session` };
    }
  }
  return { ok: true };
}
