/**
 * Visual planner consent (audit B14; CU-PLAN-01–08, CU-PERM-02/08,
 * CU-VISION-03/13–16; design §§5.9, 7.8, 12).
 *
 * The visual planner is default-off. Enabling it is an EXPLICIT consent that
 * names the configured image-capable provider/model and the policy text the
 * user saw; a bare `visualPlannerEnabled: true` is refused. Consent is
 * evaluated again on every image attachment against the CURRENT provider/
 * model, policy revision and suppression state (handoff, sign-in, password,
 * verification), so a provider change or a turned-off planner takes effect
 * by the next observation. Everything here is pure; the IPC handler and the
 * attachment path call into it and map verdicts to shared error codes.
 */
import type {
  ComputerUseErrorCode,
  ComputerUseSettings,
  VisualPlannerConsent,
} from "@/entityTypes/computerUseTypes";

/** Revision of the consent text; bumping it makes every prior consent stale. */
export const VISUAL_PLANNER_POLICY_REVISION = "visual-planner-consent-v1";

/** The planner provider/model the user's chat is configured with. */
export interface PlannerProviderInfo {
  readonly provider: string;
  readonly modelId: string;
  /** Whether this provider/model accepts image input at all. */
  readonly supportsImageInput: boolean;
}

export type ConsentVerdict =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: ComputerUseErrorCode; readonly reason: string };

export type SettingsChangeResult =
  | { readonly ok: true; readonly next: ComputerUseSettings }
  | { readonly ok: false; readonly code: ComputerUseErrorCode; readonly reason: string };

/** What the settings handler needs from the composition root to decide. */
export interface SettingsChangeEnvironment {
  readonly provider: PlannerProviderInfo | null;
  readonly sessionsActive: boolean;
  /** Whether a grounding model runtime id is installed and compatible. */
  readonly isModelReady: (runtimeId: string) => boolean;
  readonly now: () => number;
}

const MAX_IDENTITY_LENGTH = 200;

/** Consent is current only for this exact provider/model and policy text. */
export function isConsentCurrent(
  consent: VisualPlannerConsent | null | undefined,
  provider: PlannerProviderInfo | null,
  policyRevision: string
): boolean {
  if (!consent || !provider) return false;
  return (
    consent.provider === provider.provider &&
    consent.modelId === provider.modelId &&
    consent.policyRevision === policyRevision
  );
}

/** Structural validation of a consent record arriving over IPC. */
export function isValidConsent(value: unknown): value is VisualPlannerConsent {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.provider === "string" &&
    record.provider.length > 0 &&
    record.provider.length <= MAX_IDENTITY_LENGTH &&
    typeof record.modelId === "string" &&
    record.modelId.length > 0 &&
    record.modelId.length <= MAX_IDENTITY_LENGTH &&
    typeof record.policyRevision === "string" &&
    record.policyRevision.length > 0 &&
    record.policyRevision.length <= MAX_IDENTITY_LENGTH &&
    typeof record.grantedAt === "number" &&
    Number.isFinite(record.grantedAt) &&
    record.grantedAt >= 0
  );
}

/**
 * Apply a settings change under the consent rules. Model selection is
 * rejected unless qualified and blocked while a session exists; enabling the
 * visual planner requires current explicit consent with an image-capable
 * provider; disabling is always allowed.
 */
export function applySettingsChange(
  input: Partial<ComputerUseSettings>,
  current: ComputerUseSettings,
  env: SettingsChangeEnvironment
): SettingsChangeResult {
  const next: ComputerUseSettings = { ...current, ...input };

  if (input.groundingModelRuntimeId !== undefined && input.groundingModelRuntimeId !== current.groundingModelRuntimeId) {
    if (env.sessionsActive) {
      return {
        ok: false,
        code: "desktop_busy",
        reason: "A Computer Use session is active; stop it before changing the grounding model",
      };
    }
    if (next.groundingModelRuntimeId !== null && !env.isModelReady(next.groundingModelRuntimeId)) {
      return {
        ok: false,
        code: "model_not_ready",
        reason: "Selected grounding model is not installed or not compatible with this target",
      };
    }
  }

  if (input.visualPlannerConsent !== undefined && input.visualPlannerConsent !== null) {
    if (!isValidConsent(input.visualPlannerConsent)) {
      return { ok: false, code: "invalid_request" as ComputerUseErrorCode, reason: "Malformed visual planner consent" };
    }
  }

  // Any change that grants or relies on consent passes the enable gate, whose
  // order is: provider configured → provider accepts images → consent current.
  if (input.visualPlannerEnabled === true || input.visualPlannerConsent != null) {
    const verdict = evaluateVisualPlannerEnable(next.visualPlannerConsent, env.provider);
    if (!verdict.ok) return verdict;
  }
  return { ok: true, next };
}

/** Enablement gate: image-capable provider + current explicit consent. */
export function evaluateVisualPlannerEnable(
  consent: VisualPlannerConsent | null,
  provider: PlannerProviderInfo | null
): ConsentVerdict {
  if (!provider) {
    return {
      ok: false,
      code: "planner_mode_unavailable",
      reason: "No planner provider is configured; the visual planner cannot be enabled",
    };
  }
  if (!provider.supportsImageInput) {
    return {
      ok: false,
      code: "planner_mode_unavailable",
      reason: "The configured planner provider/model does not accept images",
    };
  }
  if (!isConsentCurrent(consent, provider, VISUAL_PLANNER_POLICY_REVISION)) {
    return {
      ok: false,
      code: "permission_denied",
      reason: "Visual planner requires explicit consent naming the configured provider/model",
    };
  }
  return { ok: true };
}

/**
 * Per-attachment gate (CU-PLAN-04/06): enabled, consent still current for
 * the provider in use, and capture not suppressed by a sensitive state.
 */
export function evaluateImageAttachment(input: {
  readonly settings: ComputerUseSettings;
  readonly provider: PlannerProviderInfo | null;
  readonly policyRevision: string;
  /** True during handoff, sign-in, password and verification states. */
  readonly suppressed: boolean;
}): ConsentVerdict {
  if (!input.settings.visualPlannerEnabled) {
    return { ok: false, code: "permission_denied", reason: "Visual planner is disabled" };
  }
  if (input.suppressed) {
    return {
      ok: false,
      code: "permission_denied",
      reason: "Capture is suppressed during handoff, sign-in, password and verification states",
    };
  }
  if (!isConsentCurrent(input.settings.visualPlannerConsent, input.provider, input.policyRevision)) {
    return {
      ok: false,
      code: "permission_denied",
      reason: "Visual planner consent is stale for the configured provider/model; fresh consent required",
    };
  }
  return { ok: true };
}
