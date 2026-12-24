/**
 * Planner provider reader (T05; CU-PLAN-01–03, CU-PERM-02; design §12).
 *
 * The B14 consent helper binds consent to a provider/model, but consent can
 * only be checked against the ACTUAL chat configuration. This reader resolves
 * it: the configured local provider (preset + host, default model) in local
 * mode, the hosted provider with the model the user selected for screenshots
 * in hosted mode. Image capability is conservative — an unknown model is not
 * image-capable — so the visual planner stays off until a known-capable
 * model is configured. Read on every call: a provider or model change
 * immediately invalidates an existing consent.
 *
 * Electron-free; the configuration sources are injected by the composition.
 */
import type { PlannerProviderInfo } from "@/service/computerUse/ComputerUsePlannerConsent";
import type { LocalAIProviderConfig } from "@/entityTypes/aiProviderTypes";

/**
 * Known vision-capable model families. Deliberately conservative: a model
 * that is not matched is treated as text-only.
 */
const IMAGE_CAPABLE_MODEL_PATTERNS: readonly RegExp[] = [
  /(^|[/:])gpt-4o(-mini)?\b/i,
  /(^|[/:])gpt-4\.1(-mini|-nano)?\b/i,
  /gpt-4(-turbo)?-vision/i,
  /\bclaude-(3[.-]5-sonnet|3[.-]7|4|opus-4|sonnet-4|haiku-4)\b/i,
  /\bclaude-(sonnet|opus|haiku)-4\b/i,
  /\bgemini-(1\.5|2\.[05]|3)/i,
  /\bqwen[0-9.]*-vl\b/i,
  /\bqwen[0-9.]*-vl-/i,
  /\bglm-4v/i,
  /\bllava\b/i,
  /\bpixtral\b/i,
  /\binternvl[0-9.-]*\b/i,
  /\bminicpm-v\b/i,
  /\bmolmo\b/i,
  /\bgrok-(2-)?vision/i,
];

/** Whether a model id belongs to a known image-capable family. */
export function isImageCapableModel(modelId: string): boolean {
  if (!modelId) return false;
  return IMAGE_CAPABLE_MODEL_PATTERNS.some((pattern) => pattern.test(modelId));
}

export interface PlannerProviderReaderDeps {
  readonly getMode: () => "hosted" | "local";
  readonly getLocalProviderConfig: () => LocalAIProviderConfig | null;
  readonly getPlannerSettings: () => { readonly visualPlannerModelId: string | null };
}

/** Stable provider identity for the consent record: preset + endpoint host. */
function localProviderIdentity(config: LocalAIProviderConfig): string | null {
  try {
    const host = new URL(config.baseUrl).host;
    return `${config.preset}:${host}`;
  } catch {
    return null;
  }
}

export function createPlannerProviderReader(deps: PlannerProviderReaderDeps): () => PlannerProviderInfo | null {
  return () => {
    try {
      if (deps.getMode() === "local") {
        const config = deps.getLocalProviderConfig();
        if (!config) return null;
        const provider = localProviderIdentity(config);
        if (!provider) return null;
        return {
          provider,
          modelId: config.defaultModel,
          supportsImageInput: isImageCapableModel(config.defaultModel),
        };
      }
      const modelId = deps.getPlannerSettings().visualPlannerModelId;
      if (!modelId) return null;
      return {
        provider: "aifetchly-hosted",
        modelId,
        supportsImageInput: isImageCapableModel(modelId),
      };
    } catch {
      // An unreachable configuration source cannot authorize anything.
      return null;
    }
  };
}
