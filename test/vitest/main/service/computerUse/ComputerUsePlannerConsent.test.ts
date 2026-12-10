// Audit B14 (CU-PLAN-01–08, CU-PERM-02/08, CU-VISION-03/13–16; design §§5.9,
// 7.8, 12): the visual planner is default-off and its enablement is an
// EXPLICIT consent bound to the configured image-capable provider/model and
// the policy text the user saw. Consent that names another provider/model or
// an older policy is stale; attachments are gated per observation on current
// consent, capability and suppression state; an unqualified grounding model
// is rejected instead of stored.
import { describe, it, expect } from "vitest";
import {
  VISUAL_PLANNER_POLICY_REVISION,
  applySettingsChange,
  evaluateImageAttachment,
  isConsentCurrent,
  type PlannerProviderInfo,
} from "@/service/computerUse/ComputerUsePlannerConsent";
import { TokenComputerUseSettingsStore } from "@/service/computerUse/ComputerUseSettingsStore";
import {
  DEFAULT_COMPUTER_USE_SETTINGS,
  type ComputerUseSettings,
  type VisualPlannerConsent,
} from "@/entityTypes/computerUseTypes";

const PROVIDER: PlannerProviderInfo = {
  provider: "openai",
  modelId: "gpt-test",
  supportsImageInput: true,
};

const CONSENT: VisualPlannerConsent = {
  provider: "openai",
  modelId: "gpt-test",
  policyRevision: VISUAL_PLANNER_POLICY_REVISION,
  grantedAt: 1_700_000_000_000,
};

const env = (overrides: Partial<Parameters<typeof applySettingsChange>[2]> = {}) : { provider: PlannerProviderInfo | null; sessionsActive: boolean; isModelReady: (runtimeId: string) => boolean; now: () => number; } => ({
  provider: PROVIDER,
  sessionsActive: false,
  isModelReady: () => true,
  now: () => 1_700_000_000_000,
  ...overrides,
});

const base: ComputerUseSettings = { ...DEFAULT_COMPUTER_USE_SETTINGS, visualPlannerEnabled: false };

describe("B14: isConsentCurrent", () => {
  it("consent is bound to the exact provider/model and policy revision", () => {
    expect(isConsentCurrent(CONSENT, PROVIDER, VISUAL_PLANNER_POLICY_REVISION)).toBe(true);
    expect(isConsentCurrent(CONSENT, { ...PROVIDER, modelId: "other" }, VISUAL_PLANNER_POLICY_REVISION)).toBe(false);
    expect(isConsentCurrent(CONSENT, { ...PROVIDER, provider: "anthropic" }, VISUAL_PLANNER_POLICY_REVISION)).toBe(false);
    expect(isConsentCurrent(CONSENT, PROVIDER, "visual-planner-consent-v0")).toBe(false);
    expect(isConsentCurrent(null, PROVIDER, VISUAL_PLANNER_POLICY_REVISION)).toBe(false);
  });
});

describe("B14: applySettingsChange — enabling the visual planner", () => {
  it("the reproduced defect: a bare visualPlannerEnabled=true is refused", () => {
    const result = applySettingsChange({ visualPlannerEnabled: true }, base, env());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("permission_denied");
  });

  it("explicit consent naming the provider/model and policy enables it and is persisted", () => {
    const result = applySettingsChange(
      { visualPlannerEnabled: true, visualPlannerConsent: CONSENT },
      base,
      env()
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.next.visualPlannerEnabled).toBe(true);
      expect(result.next.visualPlannerConsent).toEqual(CONSENT);
    }
  });

  it("consent for a different provider/model is stale and refused", () => {
    const result = applySettingsChange(
      { visualPlannerEnabled: true, visualPlannerConsent: { ...CONSENT, modelId: "older-model" } },
      base,
      env()
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("permission_denied");
  });

  it("a provider that cannot accept images makes the planner mode unavailable", () => {
    const result = applySettingsChange(
      { visualPlannerEnabled: true, visualPlannerConsent: CONSENT },
      base,
      env({ provider: { ...PROVIDER, supportsImageInput: false } })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("planner_mode_unavailable");
  });

  it("no configured planner provider fails closed", () => {
    const result = applySettingsChange(
      { visualPlannerEnabled: true, visualPlannerConsent: CONSENT },
      base,
      env({ provider: null })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("planner_mode_unavailable");
  });

  it("turning it off is always allowed and takes effect immediately", () => {
    const enabled: ComputerUseSettings = { ...base, visualPlannerEnabled: true, visualPlannerConsent: CONSENT };
    const result = applySettingsChange({ visualPlannerEnabled: false }, enabled, env({ provider: null }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.next.visualPlannerEnabled).toBe(false);
  });
});

describe("B14: applySettingsChange — grounding model selection", () => {
  it("an unqualified model id is rejected instead of stored", () => {
    const result = applySettingsChange({ groundingModelRuntimeId: "gui-actor-3b" }, base, env({ isModelReady: () => false }));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("model_not_ready");
  });

  it("a model change while a session exists is desktop_busy", () => {
    const result = applySettingsChange(
      { groundingModelRuntimeId: "gui-actor-2b" },
      base,
      env({ sessionsActive: true })
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("desktop_busy");
  });

  it("a qualified model id is stored", () => {
    const result = applySettingsChange({ groundingModelRuntimeId: "gui-actor-2b" }, base, env());
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.next.groundingModelRuntimeId).toBe("gui-actor-2b");
  });
});

describe("B14: evaluateImageAttachment", () => {
  const enabled: ComputerUseSettings = { ...base, visualPlannerEnabled: true, visualPlannerConsent: CONSENT };

  it("attaches only when enabled, consent is current and capture is not suppressed", () => {
    expect(evaluateImageAttachment({ settings: enabled, provider: PROVIDER, policyRevision: VISUAL_PLANNER_POLICY_REVISION, suppressed: false }).ok).toBe(true);
  });

  it("refuses while disabled, even with a stored consent", () => {
    const verdict = evaluateImageAttachment({ settings: { ...enabled, visualPlannerEnabled: false }, provider: PROVIDER, policyRevision: VISUAL_PLANNER_POLICY_REVISION, suppressed: false });
    expect(verdict.ok).toBe(false);
  });

  it("refuses when the provider/model changed after consent", () => {
    const verdict = evaluateImageAttachment({ settings: enabled, provider: { ...PROVIDER, modelId: "new-model" }, policyRevision: VISUAL_PLANNER_POLICY_REVISION, suppressed: false });
    expect(verdict.ok).toBe(false);
  });

  it("refuses during handoff, sign-in, password and verification states", () => {
    const verdict = evaluateImageAttachment({ settings: enabled, provider: PROVIDER, policyRevision: VISUAL_PLANNER_POLICY_REVISION, suppressed: true });
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.code).toBe("permission_denied");
  });
});

describe("B14: consent persists through the settings store", () => {
  it("round-trips the consent and reads legacy blobs without one", () : void => {
    const values = new Map<string, string>();
    const token = {
      getValue: (key: string): string | undefined => values.get(key),
      setValue: (key: string, value: string): void => {
        values.set(key, value);
      },
    };
    const store = new TokenComputerUseSettingsStore(token as never);
    store.write({ ...base, visualPlannerEnabled: true, visualPlannerConsent: CONSENT });
    expect(store.read().visualPlannerConsent).toEqual(CONSENT);

    values.set(
      "COMPUTER_USE_SETTINGS",
      JSON.stringify({
        localVisionEnabled: false,
        groundingModelRuntimeId: null,
        visualPlannerEnabled: false,
        stopHotkey: DEFAULT_COMPUTER_USE_SETTINGS.stopHotkey,
        debugCaptureEnabled: false,
        debugRetentionDays: 14,
      })
    );
    expect(store.read().visualPlannerConsent).toBeNull();
  });
});
