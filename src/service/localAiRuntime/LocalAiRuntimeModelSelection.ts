/**
 * Catalog v2 model selection (audit B06; design §§5.9, 7.3–7.4).
 *
 * A model entry is compatible only when the WHOLE tuple holds: the app
 * version window, the registered adapter's identity (id, version, contract,
 * architecture, processing revisions) AND a native runtime that resolves for
 * THIS target — platform, arch and ABI — at or above the required version,
 * offering at least one of the model's execution providers. The previous
 * selection took the first sufficiently new runtime entry regardless of its
 * target, so a Windows runtime could vouch for a Mac install.
 *
 * Pure: the module delegates here so the rule is testable without a module
 * instance, and both selection sites see the same answer.
 */
import semver from "semver";
import {
  LocalAiRuntimeError,
  type LocalAiRuntimeCatalogV2,
  type LocalAiRuntimeId,
  type LocalAiRuntimeTarget,
  type ModelCatalogEntryV2,
  type NativeRuntimeCatalogEntryV2,
} from "@/entityTypes/localAiRuntimeTypes";
import {
  capabilitiesOf,
  processingRevisionsOf,
} from "@/childprocess/computer-use/grounding/GroundingAdapterRegistry";

/**
 * The native runtime a model would run on for this target: same platform,
 * arch and ABI, at or above the required version, highest version first.
 * Null when nothing resolves — the caller must treat that as incompatible.
 */
export function compatibleRuntimeForModel(
  catalog: LocalAiRuntimeCatalogV2,
  entry: ModelCatalogEntryV2,
  target: LocalAiRuntimeTarget
): NativeRuntimeCatalogEntryV2 | null {
  const matches = catalog.runtimes.filter(
    (r): r is NativeRuntimeCatalogEntryV2 =>
      r.packageKind === "native_runtime" &&
      r.runtimeId === entry.requiresRuntime.runtimeId &&
      r.platform === target.platform &&
      r.arch === target.arch &&
      r.nodeModuleAbi === target.nodeModuleAbi &&
      semver.gte(r.runtimeVersion, entry.requiresRuntime.minVersion)
  );
  if (matches.length === 0) return null;
  return matches.sort((a, b) => semver.rcompare(a.runtimeVersion, b.runtimeVersion))[0];
}

/**
 * The registered adapter must implement the model's adapter id at a version
 * it can run: same major.minor and not newer than this build. Patch
 * differences are tolerated (bug-fix releases of one adapter line).
 */
function adapterVersionCompatible(registered: string, required: string): boolean {
  if (!semver.valid(registered) || !semver.valid(required)) return false;
  return (
    semver.major(registered) === semver.major(required) &&
    semver.minor(registered) === semver.minor(required) &&
    semver.gte(registered, required)
  );
}

/** Complete compatibility tuple for one model entry against this build + target. */
export function isModelEntryCompatible(
  catalog: LocalAiRuntimeCatalogV2,
  entry: ModelCatalogEntryV2,
  target: LocalAiRuntimeTarget
): boolean {
  const appOk =
    semver.satisfies(target.appVersion, `>=${entry.minAppVersion}`) &&
    (!entry.maxAppVersion || semver.satisfies(target.appVersion, `<=${entry.maxAppVersion}`));
  if (!appOk) return false;
  const capabilities = capabilitiesOf(entry.groundingAdapterId);
  if (
    !capabilities ||
    !adapterVersionCompatible(capabilities.version, entry.groundingAdapterVersion) ||
    capabilities.contractVersion !== entry.groundingContractVersion ||
    capabilities.architecture !== entry.modelArchitecture
  ) {
    return false;
  }
  const revisions = processingRevisionsOf(entry.groundingAdapterId);
  if (
    !revisions ||
    revisions.preprocessingRevision !== entry.preprocessingRevision ||
    revisions.decodingRevision !== entry.decodingRevision
  ) {
    return false;
  }
  const runtime = compatibleRuntimeForModel(catalog, entry, target);
  if (!runtime) return false;
  return entry.supportedExecutionProviders.some((provider) =>
    (runtime.executionProviders ?? ["cpu"]).includes(provider)
  );
}

/**
 * Newest compatible model entry for a runtime id, or an explicit
 * `runtime_catalog_target_missing` error — never a silent fallback to an
 * entry whose tuple only partially matches.
 */
export function selectCompatibleModelV2(
  catalog: LocalAiRuntimeCatalogV2,
  runtimeId: LocalAiRuntimeId,
  target: LocalAiRuntimeTarget
): ModelCatalogEntryV2 {
  const candidates = catalog.runtimes.filter(
    (e): e is ModelCatalogEntryV2 => e.runtimeId === runtimeId && e.packageKind === "model"
  );
  if (candidates.length === 0) {
    throw new LocalAiRuntimeError(
      "runtime_catalog_target_missing",
      `No ${runtimeId} model entry in the v2 catalog.`
    );
  }
  const compatible = candidates
    .filter((entry) => isModelEntryCompatible(catalog, entry, target))
    .sort((a, b) => semver.rcompare(a.runtimeVersion, b.runtimeVersion));
  const chosen = compatible[0];
  if (!chosen) {
    throw new LocalAiRuntimeError(
      "runtime_catalog_target_missing",
      `No ${runtimeId} model entry compatible with app ${target.appVersion}, ` +
        `${target.platform}/${target.arch} ABI ${target.nodeModuleAbi} and this build's adapters.`
    );
  }
  return chosen;
}
