// T05 (CU-PERM-01/02; design §12): capture, input, debug and remote-image are
// independent permissions — each operation checks only what it needs, so
// turning one off never silently flips another. Input off = locate-only;
// remote images additionally need current visual-planner consent.
import { describe, it, expect } from "vitest";
import {
  derivePermissionState,
  evaluatePermission,
  OPERATION_PERMISSIONS,
} from "@/service/computerUse/ComputerUsePermissions";
import { VISUAL_PLANNER_POLICY_REVISION } from "@/service/computerUse/ComputerUsePlannerConsent";
import { DEFAULT_COMPUTER_USE_SETTINGS, type ComputerUseSettings } from "@/entityTypes/computerUseTypes";

const PROVIDER = { provider: "openai", modelId: "gpt-4.1", supportsImageInput: true };
const CONSENT = { provider: "openai", modelId: "gpt-4.1", policyRevision: VISUAL_PLANNER_POLICY_REVISION, grantedAt: 1 };

describe("T05: derivePermissionState", () => {
  it("with AI enabled everything the settings allow is on", () => {
    const settings: ComputerUseSettings = {
      ...DEFAULT_COMPUTER_USE_SETTINGS,
      visualPlannerEnabled: true,
      visualPlannerConsent: CONSENT,
      debugCaptureEnabled: true,
    };
    expect(derivePermissionState({ settings, aiEnabled: true, provider: PROVIDER })).toEqual({
      capture: true, input: true, debug: true, remoteImage: true,
    });
  });

  it("AI disabled turns off capture (and with it input and remote images) but never the local debug recording", () => {
    const settings: ComputerUseSettings = { ...DEFAULT_COMPUTER_USE_SETTINGS, debugCaptureEnabled: true };
    expect(derivePermissionState({ settings, aiEnabled: false, provider: PROVIDER })).toEqual({
      capture: false, input: false, debug: true, remoteImage: false,
    });
  });

  it("input is independent: inputEnabled false means locate-only while capture stays on", () => {
    const settings: ComputerUseSettings = { ...DEFAULT_COMPUTER_USE_SETTINGS, inputEnabled: false };
    expect(derivePermissionState({ settings, aiEnabled: true, provider: PROVIDER })).toMatchObject({ capture: true, input: false });
  });

  it("remote images need current consent; a provider change or disabled planner turns them off", () => {
    const consented: ComputerUseSettings = { ...DEFAULT_COMPUTER_USE_SETTINGS, visualPlannerEnabled: true, visualPlannerConsent: CONSENT };
    expect(derivePermissionState({ settings: consented, aiEnabled: true, provider: PROVIDER }).remoteImage).toBe(true);
    expect(derivePermissionState({ settings: consented, aiEnabled: true, provider: { ...PROVIDER, modelId: "other" } }).remoteImage).toBe(false);
    expect(derivePermissionState({ settings: { ...consented, visualPlannerEnabled: false }, aiEnabled: true, provider: PROVIDER }).remoteImage).toBe(false);
  });
});

describe("T05: evaluatePermission", () => {
  const all = { capture: true, input: true, debug: false, remoteImage: false };

  it("each operation checks only its own permissions", () => {
    expect(OPERATION_PERMISSIONS).toEqual({ observe: ["capture"], act: ["capture", "input"], debug: ["debug"], attachImage: ["capture", "remoteImage"] });
    expect(evaluatePermission(all, "observe")).toEqual({ ok: true });
    expect(evaluatePermission(all, "act")).toEqual({ ok: true });
    expect(evaluatePermission(all, "debug")).toMatchObject({ ok: false, code: "permission_denied", reason: expect.stringContaining("debug") });
    expect(evaluatePermission(all, "attachImage")).toMatchObject({ ok: false, code: "permission_denied", reason: expect.stringContaining("remoteImage") });
  });

  it("input off refuses acting while observing still works (locate-only)", () => {
    const state = { ...all, input: false };
    expect(evaluatePermission(state, "observe").ok).toBe(true);
    expect(evaluatePermission(state, "act")).toMatchObject({ ok: false, code: "permission_denied", reason: expect.stringContaining("input") });
  });

  it("capture off is reported as the AI gate, not as a permission toggle", () => {
    expect(evaluatePermission({ ...all, capture: false }, "act")).toMatchObject({ ok: false, code: "ai_disabled" });
  });
});
