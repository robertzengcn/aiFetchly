/**
 * R07: the active grounding model and the installed native runtime must be a
 * compatible PAIR before a vision consumer (a Computer Use session, worker or
 * probe) may use them.
 *
 * Version and provider compatibility alone are not enough: a model is only
 * usable when its catalog entry requires no newer runtime than the one that is
 * actually installed AND the model and runtime share at least one execution
 * provider. A runtime that declares no provider still offers the CPU
 * fallback. Pure, so the module and its tests share one rule.
 */
import semver from "semver";
import type {
  GroundingExecutionProviderId,
  InstalledGroundingModelManifest,
  ModelCatalogEntryV2,
} from "@/entityTypes/localAiRuntimeTypes";

export type VisionPairValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

export interface VisionPairInput {
  /**
   * The installed model record. Absent in degraded compositions where only
   * the active versions are known; the catalog identity cross-check is then
   * skipped and the version/provider rules still apply.
   */
  readonly model?: InstalledGroundingModelManifest;
  readonly catalogModel: ModelCatalogEntryV2;
  readonly runtime: {
    readonly runtimeVersion: string;
    readonly executionProviders: readonly GroundingExecutionProviderId[];
  };
}

/** Validate one installed model + native runtime pair (audit R07). */
export function validateVisionPair(input: VisionPairInput): VisionPairValidation {
  const { model, catalogModel, runtime } = input;
  const required = catalogModel.requiresRuntime;
  if (semver.lt(runtime.runtimeVersion, required.minVersion)) {
    return {
      ok: false,
      reason: `The installed runtime (${runtime.runtimeVersion}) is older than the model requires (${required.minVersion}).`,
    };
  }
  // A runtime that declares no provider still offers the CPU fallback.
  const available: readonly GroundingExecutionProviderId[] =
    runtime.executionProviders.length > 0 ? runtime.executionProviders : ["cpu"];
  const shared = catalogModel.supportedExecutionProviders.filter((provider) =>
    available.includes(provider)
  );
  if (shared.length === 0) {
    return {
      ok: false,
      reason:
        `No shared execution provider: the model supports ` +
        `${catalogModel.supportedExecutionProviders.join(", ")} but the runtime offers ` +
        `${available.join(", ")}.`,
    };
  }
  if (model && model.runtimeId !== catalogModel.runtimeId) {
    return {
      ok: false,
      reason: `The installed model ${model.runtimeId} does not match the catalog entry ${catalogModel.runtimeId}.`,
    };
  }
  return { ok: true };
}
