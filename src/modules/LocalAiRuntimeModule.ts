/**
 * LocalAiRuntimeModule — orchestrates runtime lifecycle use cases
 * (design §20). Coordinates catalog, compatibility, download, extraction,
 * health, state, resolver, and the operation coordinator. Holds in-memory
 * one-time consent grants (design §14.2). All install filesystem work goes
 * through the path service + state store; this module never constructs raw
 * runtime paths.
 */
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import semver from "semver";
import {
  LOCAL_AI_MODEL_RUNTIME_IDS,
  LOCAL_AI_RUNTIME_GROUPS,
  LOCAL_AI_RUNTIME_IDS_V2,
} from "@/entityTypes/localAiRuntimeTypes";
import { localAiRuntimePackageManifestSchema } from "@/schemas/localAiRuntime";
import type {
  LocalAiRuntimeCatalogEntry,
  LocalAiRuntimeDownloadPhase,
  LocalAiRuntimeDownloadProgress,
  LocalAiRuntimeId,
  LocalAiRuntimeInstallOffer,
  LocalAiRuntimeInstallRequest,
  LocalAiRuntimeInstallResult,
  LocalAiRuntimeRemoveRequest,
  LocalAiRuntimeGroupId,
  LocalAiRuntimeInstallSetOffer,
  LocalAiRuntimeInstallSetRequest,
  LocalAiRuntimeInstallSetResult,
  LocalAiRuntimeStatus,
  LocalAiRuntimeTarget,
  LocalAiRuntimeUpdateOffer,
  ModelCatalogEntryV2,
  NativeRuntimeCatalogEntryV2,
  InstalledGroundingModelManifest,
  ResolvedLocalAiRuntime,
  RuntimeOperationLease,
  GroundingExecutionProviderId,
} from "@/entityTypes/localAiRuntimeTypes";
import type { PendingActivationRecord } from "@/service/localAiRuntime/LocalAiRuntimeStateStore";
import type { RuntimeDiagnosis } from "@/service/localAiRuntime/LocalAiRuntimeResolver";
import { LocalAiRuntimeError } from "@/entityTypes/localAiRuntimeTypes";
import type { LocalAiRuntimePathService } from "@/service/localAiRuntime/LocalAiRuntimePathService";
import { parseInstalledGroundingModelManifest } from "@/service/localAiRuntime/LocalAiRuntimeModelManifestAdapter";
import { selectCompatibleModelV2 } from "@/service/localAiRuntime/LocalAiRuntimeModelSelection";
import { validateVisionPair } from "@/service/localAiRuntime/LocalAiRuntimeVisionPair";
import type { LocalAiRuntimeStateStore } from "@/service/localAiRuntime/LocalAiRuntimeStateStore";
import type { LocalAiRuntimeCatalogService } from "@/service/localAiRuntime/LocalAiRuntimeCatalogService";
import type { LocalAiRuntimeCompatibilityService } from "@/service/localAiRuntime/LocalAiRuntimeCompatibilityService";
import type { LocalAiRuntimeDownloadService } from "@/service/localAiRuntime/LocalAiRuntimeDownloadService";
import type { LocalAiRuntimeResolver } from "@/service/localAiRuntime/LocalAiRuntimeResolver";
import type { LocalAiRuntimeOperationCoordinator } from "@/service/localAiRuntime/LocalAiRuntimeOperationCoordinator";
import type { LocalAiRuntimeHealthService } from "@/service/localAiRuntime/LocalAiRuntimeHealthService";
import {
  extractRuntimeArchive,
  validateExtractedPackage,
} from "@/service/localAiRuntime/LocalAiRuntimeExtractor";
import { patchSherpaNativeOnnxInDir } from "@/service/localAiRuntime/LocalAiRuntimeMachOPatcher";
import { renameWithRetry } from "@/service/localAiRuntime/renameWithRetry";
import { RUNTIME_CONSENT_TTL_MS } from "@/service/localAiRuntime/localAiRuntimeConstants";

interface SetConsentGrant {
  operationId: string;
  entries: readonly {
    runtimeId: LocalAiRuntimeId;
    runtimeVersion: string;
    identityHash: string;
  }[];
  consentToken: string;
  expiresAt: number;
}

interface ConsentGrant {
  operationId: string;
  runtimeId: LocalAiRuntimeId;
  runtimeVersion: string;
  entrySha256: string;
  consentToken: string;
  expiresAt: number;
}

export interface LocalAiRuntimeModuleDeps {
  paths: LocalAiRuntimePathService;
  state: LocalAiRuntimeStateStore;
  catalog: LocalAiRuntimeCatalogService;
  compatibility: LocalAiRuntimeCompatibilityService;
  download: LocalAiRuntimeDownloadService;
  resolver: LocalAiRuntimeResolver;
  coordinator: LocalAiRuntimeOperationCoordinator;
  health: LocalAiRuntimeHealthService;
  target: LocalAiRuntimeTarget;
  publishProgress: (progress: LocalAiRuntimeDownloadProgress) => void;
  /** Dispose an idle worker so a new active version can take over. */
  disposeIdleWorker?: (runtimeId: LocalAiRuntimeId) => Promise<void>;
  /** Resolve model directories to optionally remove with a runtime. */
  getModelDirs?: (runtimeId: LocalAiRuntimeId) => string[];
  /** Health-check timeout for install/repair smoke tests. */
  healthCheckTimeoutMs?: number;
  /** v2 catalog accessor (computer-use §7.3); required for install sets. */
  getCatalogV2?: () => Promise<import("@/entityTypes/localAiRuntimeTypes").LocalAiRuntimeCatalogV2>;
  /** Resumable model file-set downloader (§7.5); required for model installs. */
  fileSetDownload?: LocalAiRuntimeFileSetDownloadServiceLike;
  /** Total system memory probe (§7.8); defaults to os.totalmem. */
  totalMemoryBytes?: () => number;
  /**
   * Audit B07: load the installed model before it becomes active. Absent =
   * every file of the set must exist (weaker); a probe that throws or returns
   * false fails the activation and restores the previous bytes.
   */
  probeModel?: (input: {
    runtimeId: LocalAiRuntimeId;
    runtimeVersion: string;
    versionRoot: string;
    manifestSha256: string;
    /** Audit D05: the validated candidate record; the probe must not re-read disk. */
    manifest: InstalledGroundingModelManifest;
    /**
     * Audit R07: the resolved native runtime the model depends on. The probe
     * runs while this version is leased so an upgrade cannot swap under it.
     */
    runtime?: { runtimeId: LocalAiRuntimeId; runtimeVersion: string };
  }) => Promise<boolean>;
}

/** Structural seam over LocalAiRuntimeFileSetDownloadService. */
export interface LocalAiRuntimeFileSetDownloadServiceLike {
  download(request: {
    operationId: string;
    entry: ModelCatalogEntryV2;
    stagingRoot: string;
    signal: AbortSignal;
    onProgress: (progress: LocalAiRuntimeDownloadProgress) => void;
  }): Promise<{ totalBytes: number; files: readonly { path: string; sha256: string; sizeBytes: number }[] }>;
}

function grantKeyOf(operationId: string, runtimeId: LocalAiRuntimeId): string {
  return `${operationId}|${runtimeId}`;
}

function isModelRuntimeId(runtimeId: LocalAiRuntimeId): boolean {
  return (LOCAL_AI_MODEL_RUNTIME_IDS as readonly string[]).includes(runtimeId);
}

export class LocalAiRuntimeModule {
  private readonly grants = new Map<string, ConsentGrant>();
  private readonly setGrants = new Map<string, SetConsentGrant>();

  constructor(private readonly deps: LocalAiRuntimeModuleDeps) {}

  // ---- status ----

  async listStatuses(group?: LocalAiRuntimeGroupId): Promise<LocalAiRuntimeStatus[]> {
    const ids: LocalAiRuntimeId[] = group
      ? ([...LOCAL_AI_RUNTIME_GROUPS[group]] as LocalAiRuntimeId[])
      : (["embedding-xenova", "voice-sherpa"] as LocalAiRuntimeId[]);
    return Promise.all(ids.map((id) => this.getStatus(id)));
  }

  async getStatus(runtimeId: LocalAiRuntimeId): Promise<LocalAiRuntimeStatus> {
    const diagnosis = await this.deps.resolver.diagnose(runtimeId);
    const base: LocalAiRuntimeStatus = {
      runtimeId,
      state: diagnosis.state,
      installedVersion: diagnosis.installedVersion,
      platform: this.deps.target.platform,
      arch: this.deps.target.arch,
    };
    if (diagnosis.state === "ready" && (diagnosis.manifest || diagnosis.modelManifest)) {
      base.lastVerifiedAt = new Date().toISOString();
    }
    // Audit R07: grounding model ids are described by the v2 catalog only; the
    // v1 catalog has no model entries and must never be consulted for them.
    if (isModelRuntimeId(runtimeId)) {
      return this.decorateModelStatus(base, diagnosis);
    }
    // For not-installed runtimes, report an available version if the catalog
    // has one (best-effort; catalog failure is non-fatal for status).
    if (diagnosis.state === "not_installed") {
      const v1 = await this.findV1Entry(runtimeId);
      if (v1) {
        base.state = "download_required";
        base.availableVersion = v1.runtimeVersion;
        base.archiveSizeBytes = v1.archiveSizeBytes;
      }
    }
    if (diagnosis.state === "ready") {
      // Check for a newer compatible version (non-blocking best-effort).
      const v1 = await this.findV1Entry(runtimeId);
      if (v1 && semver.gt(v1.runtimeVersion, diagnosis.installedVersion ?? "0.0.0")) {
        base.state = "update_available";
        base.availableVersion = v1.runtimeVersion;
        base.archiveSizeBytes = v1.archiveSizeBytes;
      }
    }
    return base;
  }

  /** Best-effort compatible v1 catalog entry; null when the catalog is unavailable. */
  private async findV1Entry(
    runtimeId: LocalAiRuntimeId
  ): Promise<{ runtimeVersion: string; archiveSizeBytes: number } | null> {
    try {
      const catalog = await this.deps.catalog.getCatalog();
      return this.deps.compatibility.findCompatibleEntry(
        catalog,
        runtimeId,
        this.deps.target
      );
    } catch {
      return null;
    }
  }

  /**
   * Audit R07: describe a grounding model id from the v2 catalog —
   * `download_required` when nothing is installed, `update_available` when a
   * newer entry exists; every other diagnosis state passes through unchanged.
   */
  private async decorateModelStatus(
    base: LocalAiRuntimeStatus,
    diagnosis: RuntimeDiagnosis
  ): Promise<LocalAiRuntimeStatus> {
    const entry = await this.selectAvailableModelV2(base.runtimeId);
    if (!entry) return base;
    if (diagnosis.state === "not_installed") {
      base.state = "download_required";
      base.availableVersion = entry.runtimeVersion;
      base.archiveSizeBytes = entry.downloadSizeBytes;
    } else if (
      diagnosis.state === "ready" &&
      semver.gt(entry.runtimeVersion, diagnosis.installedVersion ?? "0.0.0")
    ) {
      base.state = "update_available";
      base.availableVersion = entry.runtimeVersion;
      base.archiveSizeBytes = entry.downloadSizeBytes;
    }
    return base;
  }

  // ---- prepare / consent ----

  async prepareInstall(
    runtimeId: LocalAiRuntimeId
  ): Promise<LocalAiRuntimeInstallOffer> {
    // Audit R07: grounding model installs are offered from the v2 catalog.
    if (isModelRuntimeId(runtimeId)) {
      const entry = await this.requireAvailableModelV2(runtimeId);
      const operationId = randomUUID();
      const consentToken = randomUUID();
      const expiresAt = Date.now() + RUNTIME_CONSENT_TTL_MS;
      this.grants.set(operationId, {
        operationId,
        runtimeId,
        runtimeVersion: entry.runtimeVersion,
        entrySha256: entry.manifestSha256,
        consentToken,
        expiresAt,
      });
      return {
        operationId,
        runtimeId,
        runtimeVersion: entry.runtimeVersion,
        archiveSizeBytes: entry.downloadSizeBytes,
        installedSizeBytes: entry.installedSizeBytes,
        consentToken,
        expiresAt: new Date(expiresAt).toISOString(),
      };
    }
    const catalog = await this.deps.catalog.getCatalog();
    const entry = this.deps.compatibility.selectEntry(
      catalog,
      runtimeId,
      this.deps.target
    );
    const operationId = randomUUID();
    const consentToken = randomUUID();
    const expiresAt = Date.now() + RUNTIME_CONSENT_TTL_MS;
    this.grants.set(operationId, {
      operationId,
      runtimeId,
      runtimeVersion: entry.runtimeVersion,
      entrySha256: entry.sha256,
      consentToken,
      expiresAt,
    });
    return {
      operationId,
      runtimeId,
      runtimeVersion: entry.runtimeVersion,
      archiveSizeBytes: entry.archiveSizeBytes,
      installedSizeBytes: entry.installedSizeBytes,
      consentToken,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  // ---- install ----

  async install(
    input: LocalAiRuntimeInstallRequest
  ): Promise<LocalAiRuntimeInstallResult> {
    const grant = this.validateGrant(input);
    const lease = this.deps.coordinator.acquire(
      grant.runtimeId,
      grant.operationId
    );
    try {
      // Audit R07: model installs run the manifest-first v2 pipeline.
      if (isModelRuntimeId(grant.runtimeId)) {
        await this.runModelPipeline(
          grant.runtimeId,
          grant.runtimeVersion,
          grant.entrySha256,
          grant.operationId,
          lease
        );
        this.grants.delete(grant.operationId);
        return {
          operationId: grant.operationId,
          runtimeId: grant.runtimeId,
          runtimeVersion: grant.runtimeVersion,
          activated: !this.wasActivationDeferred(grant.operationId, grant.runtimeId),
        };
      }
      const catalog = await this.deps.catalog.getCatalog();
      const entry = this.deps.compatibility.selectEntry(
        catalog,
        grant.runtimeId,
        this.deps.target
      );
      if (
        entry.runtimeVersion !== grant.runtimeVersion ||
        entry.sha256 !== grant.entrySha256
      ) {
        throw new LocalAiRuntimeError(
          "runtime_manifest_invalid",
          "Catalog changed between consent and install."
        );
      }
      await this.runPipeline(entry, grant.operationId, lease);
      this.grants.delete(grant.operationId);
      return {
        operationId: grant.operationId,
        runtimeId: grant.runtimeId,
        runtimeVersion: entry.runtimeVersion,
        // Audit D07: a deferred swap is prepared, not active.
        activated: !this.wasActivationDeferred(grant.operationId, grant.runtimeId),
      };
    } finally {
      this.deps.coordinator.release(grant.operationId);
    }
  }

  cancelInstall(operationId: string): boolean {
    return this.deps.coordinator.cancel(operationId);
  }

  // ---- vision resource leases (T06/D07) ----

  private readonly visionLeases = new Map<string, readonly { readonly id: LocalAiRuntimeId; readonly version: string }[]>();

  /**
   * Lease the grounding model AND its native runtime for one consumer (a
   * Computer Use session, worker or probe). While held, an upgrade of either
   * is deferred (D07). Null when either resource is not installed — the
   * caller must then refuse the consumer.
   */
  async acquireVisionLease(input: {
    readonly sessionId: string;
    readonly modelRuntimeId: LocalAiRuntimeId;
  }): Promise<{
    readonly modelVersion: string;
    readonly runtimeId: LocalAiRuntimeId;
    readonly runtimeVersion: string;
  } | null> {
    const model = await this.deps.resolver.resolve(input.modelRuntimeId).catch(() => null);
    if (!model) return null;
    const runtime = await this.deps.resolver.resolve("grounding-onnxruntime").catch(() => null);
    if (!runtime) return null;
    // Audit R07: a lease is only granted for a compatible model + runtime
    // pair — the required runtime version and a shared execution provider.
    // The requirements live in the v2 catalog; when it is unavailable the
    // pair cannot be measured, and the lease degrades to version leasing.
    const catalog = await this.deps.getCatalogV2?.().catch(() => null);
    const catalogModel = catalog?.runtimes.find(
      (entry): entry is ModelCatalogEntryV2 =>
        entry.packageKind === "model" &&
        entry.runtimeId === input.modelRuntimeId &&
        entry.runtimeVersion === model.runtimeVersion
    );
    if (catalogModel) {
      const pair = validateVisionPair({
        model: model.modelManifest,
        catalogModel,
        runtime: {
          runtimeVersion: runtime.runtimeVersion,
          executionProviders: (runtime.manifest?.executionProviders ??
            []) as readonly GroundingExecutionProviderId[],
        },
      });
      if (!pair.ok) return null;
    }
    this.releaseVisionLease(input.sessionId);
    this.deps.coordinator.acquireVersionLease(input.modelRuntimeId, model.runtimeVersion);
    this.deps.coordinator.acquireVersionLease("grounding-onnxruntime", runtime.runtimeVersion);
    this.visionLeases.set(input.sessionId, [
      { id: input.modelRuntimeId, version: model.runtimeVersion },
      { id: "grounding-onnxruntime", version: runtime.runtimeVersion },
    ]);
    return {
      modelVersion: model.runtimeVersion,
      runtimeId: "grounding-onnxruntime",
      runtimeVersion: runtime.runtimeVersion,
    };
  }

  /** Release everything a consumer leased. Safe when nothing was leased. */
  releaseVisionLease(sessionId: string): void {
    for (const lease of this.visionLeases.get(sessionId) ?? []) {
      this.deps.coordinator.releaseVersionLease(lease.id, lease.version);
    }
    this.visionLeases.delete(sessionId);
  }

  // ---- repair ----

  async repair(
    runtimeId: LocalAiRuntimeId
  ): Promise<LocalAiRuntimeInstallResult> {
    const operationId = randomUUID();
    const lease = this.deps.coordinator.acquire(runtimeId, operationId);
    try {
      // Audit R07: repairing a grounding model reinstalls through the v2 catalog.
      if (isModelRuntimeId(runtimeId)) {
        const entry = await this.requireAvailableModelV2(runtimeId);
        await this.runModelPipeline(
          runtimeId,
          entry.runtimeVersion,
          entry.manifestSha256,
          operationId,
          lease
        );
        return {
          operationId,
          runtimeId,
          runtimeVersion: entry.runtimeVersion,
          activated: !this.wasActivationDeferred(operationId, runtimeId),
        };
      }
      const catalog = await this.deps.catalog.getCatalog();
      const entry = this.deps.compatibility.selectEntry(
        catalog,
        runtimeId,
        this.deps.target
      );
      await this.runPipeline(entry, operationId, lease);
      return {
        operationId,
        runtimeId,
        runtimeVersion: entry.runtimeVersion,
        activated: !this.wasActivationDeferred(operationId, runtimeId),
      };
    } finally {
      this.deps.coordinator.release(operationId);
    }
  }

  // ---- update check ----

  async checkForUpdate(
    runtimeId: LocalAiRuntimeId
  ): Promise<LocalAiRuntimeUpdateOffer | null> {
    const diagnosis = await this.deps.resolver.diagnose(runtimeId);
    if (!diagnosis.installedVersion) return null;
    // Audit R07: model update checks read the v2 catalog, never v1.
    if (isModelRuntimeId(runtimeId)) {
      const modelEntry = await this.selectAvailableModelV2(runtimeId);
      if (
        !modelEntry ||
        !semver.gt(modelEntry.runtimeVersion, diagnosis.installedVersion)
      ) {
        return null;
      }
      return {
        runtimeId,
        installedVersion: diagnosis.installedVersion,
        availableVersion: modelEntry.runtimeVersion,
        archiveSizeBytes: modelEntry.downloadSizeBytes,
      };
    }
    const catalog = await this.deps.catalog.getCatalog();
    const entry = this.deps.compatibility.findCompatibleEntry(
      catalog,
      runtimeId,
      this.deps.target
    );
    if (
      !entry ||
      !semver.gt(entry.runtimeVersion, diagnosis.installedVersion)
    ) {
      return null;
    }
    return {
      runtimeId,
      installedVersion: diagnosis.installedVersion,
      availableVersion: entry.runtimeVersion,
      archiveSizeBytes: entry.archiveSizeBytes,
    };
  }

  // ---- remove ----

  async remove(input: LocalAiRuntimeRemoveRequest): Promise<void> {
    const { runtimeId, removeModels } = input;
    const operationId = randomUUID();
    // Acquire serializes this remove against concurrent install/health-check
    // ops on the same runtime; the returned lease isn't needed here because
    // release is keyed by operationId in the finally block below.
    const _lease = this.deps.coordinator.acquire(runtimeId, operationId);
    try {
      const diagnosis = await this.deps.resolver.diagnose(runtimeId);
      if (diagnosis.state === "not_installed") return;
      const version = diagnosis.installedVersion;
      if (
        version &&
        this.deps.coordinator.isVersionLeased(runtimeId, version)
      ) {
        throw new LocalAiRuntimeError(
          "runtime_busy",
          `Cannot remove ${runtimeId}: a worker is using version ${version}.`,
          true
        );
      }
      await this.deps.disposeIdleWorker?.(runtimeId);
      // Audit R07: nothing a deferred activation could bring back survives the
      // removal — the durable intent, its in-memory callback, staged/backup
      // bytes and every installed version (not only the active one).
      this.deps.coordinator.clearPendingActivation(runtimeId);
      await this.deps.state.clearPendingActivation(runtimeId).catch(() => undefined);
      await this.deps.state.clearActive(runtimeId);
      await this.removeRuntimeDirectories(this.deps.paths.getRuntimeDir(runtimeId));
      if (removeModels && this.deps.getModelDirs) {
        for (const dir of this.deps.getModelDirs(runtimeId)) {
          await fs
            .rm(dir, { recursive: true, force: true })
            .catch(() => undefined);
        }
      }
    } finally {
      this.deps.coordinator.release(operationId);
    }
  }

  // ---- internals ----

  /**
   * Remove every version directory plus any `.pending-<v>` / `.backup-<v>`
   * directories beneath a runtime dir. State files (`active.json`,
   * `pending-activation.json`) live beside them and are handled separately.
   */
  private async removeRuntimeDirectories(runtimeDir: string): Promise<void> {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(runtimeDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      const removable =
        name.startsWith(".pending-") ||
        name.startsWith(".backup-") ||
        semver.valid(name) !== null;
      if (!removable) continue;
      await fs
        .rm(path.join(runtimeDir, name), { recursive: true, force: true })
        .catch(() => undefined);
    }
  }

  private async selectAvailableModelV2(
    runtimeId: LocalAiRuntimeId
  ): Promise<ModelCatalogEntryV2 | null> {
    if (!this.deps.getCatalogV2) return null;
    try {
      const catalog = await this.deps.getCatalogV2();
      return this.selectModelV2(catalog, runtimeId);
    } catch {
      return null;
    }
  }

  private async requireAvailableModelV2(
    runtimeId: LocalAiRuntimeId
  ): Promise<ModelCatalogEntryV2> {
    const entry = await this.selectAvailableModelV2(runtimeId);
    if (!entry) {
      throw new LocalAiRuntimeError(
        "runtime_catalog_target_missing",
        `No v2 catalog entry for ${runtimeId} compatible with this target.`
      );
    }
    return entry;
  }

  private validateGrant(input: LocalAiRuntimeInstallRequest): ConsentGrant {
    const grant = this.grants.get(input.operationId);
    if (!grant) {
      throw new LocalAiRuntimeError(
        "runtime_download_denied",
        "Unknown or expired install offer."
      );
    }
    if (Date.now() > grant.expiresAt) {
      this.grants.delete(input.operationId);
      throw new LocalAiRuntimeError(
        "runtime_download_denied",
        "Install offer expired."
      );
    }
    if (
      grant.runtimeId !== input.runtimeId ||
      grant.runtimeVersion !== input.expectedRuntimeVersion ||
      grant.consentToken !== input.consentToken
    ) {
      throw new LocalAiRuntimeError(
        "runtime_download_denied",
        "Install request does not match offer."
      );
    }
    return grant;
  }

  private emit(
    operationId: string,
    entry: LocalAiRuntimeCatalogEntry,
    phase: LocalAiRuntimeDownloadPhase,
    extra?: Partial<LocalAiRuntimeDownloadProgress>
  ): void {
    this.deps.publishProgress({
      operationId,
      runtimeId: entry.runtimeId,
      runtimeVersion: entry.runtimeVersion,
      phase,
      ...extra,
    });
  }

  private async runPipeline(
    entry: LocalAiRuntimeCatalogEntry,
    operationId: string,
    lease: { controller: AbortController }
  ): Promise<void> {
    await this.deps.paths.ensureOperationDirectories();
    const { archivePath, stagingRoot } =
      this.deps.paths.createOperationPaths(operationId);
    const onProgress = (progress: LocalAiRuntimeDownloadProgress): void => {
      this.deps.publishProgress(progress);
    };

    try {
      this.emit(operationId, entry, "resolving");
      // Ensure sibling operation roots exist before download/extract (first install).
      await fs.mkdir(this.deps.paths.downloadsRoot, { recursive: true });
      await fs.mkdir(path.dirname(stagingRoot), { recursive: true });
      this.emit(operationId, entry, "downloading");
      await this.deps.download.download({
        operationId,
        entry,
        destinationPath: archivePath,
        signal: lease.controller.signal,
        onProgress,
      });

      this.emit(operationId, entry, "extracting");
      const extracted = await extractRuntimeArchive(
        archivePath,
        stagingRoot,
        lease.controller.signal
      );

      if (
        entry.platform === "darwin" ||
        this.deps.target.platform === "darwin" ||
        process.platform === "darwin"
      ) {
        await patchSherpaNativeOnnxInDir(stagingRoot);
      }

      this.emit(operationId, entry, "verifying");
      const validation = await validateExtractedPackage(
        stagingRoot,
        entry,
        this.deps.target,
        extracted.totalBytes
      );
      if (!validation.ok) {
        throw new LocalAiRuntimeError(validation.code, validation.message);
      }

      this.emit(operationId, entry, "testing");
      const stagedRuntime: ResolvedLocalAiRuntime = {
        runtimeId: entry.runtimeId,
        runtimeVersion: entry.runtimeVersion,
        runtimeRoot: stagingRoot,
        manifest: validation.manifest,
        entryPath: validation.manifest.entryPoint
          ? path.join(stagingRoot, validation.manifest.entryPoint)
          : undefined,
        moduleRequirePath: validation.manifest.entryModule
          ? path.join(stagingRoot, "package.json")
          : undefined,
      };
      const health = await this.deps.health.check({
        runtime: stagedRuntime,
        mode: "runtime_only",
        timeoutMs: this.deps.healthCheckTimeoutMs ?? 30_000,
      });
      if (!health.ok) {
        throw new LocalAiRuntimeError(
          "runtime_health_check_failed",
          health.errorMessage ?? "Health check failed."
        );
      }

      this.emit(operationId, entry, "activating");
      await this.activate(entry, stagingRoot, validation, operationId);

      this.emit(operationId, entry, "done");
    } catch (error) {
      // Best-effort cleanup of staging on any failure; previous runtime stays active.
      await fs
        .rm(stagingRoot, { recursive: true, force: true })
        .catch(() => undefined);
      await fs.rm(archivePath, { force: true }).catch(() => undefined);
      throw error instanceof LocalAiRuntimeError
        ? error
        : new LocalAiRuntimeError(
            "runtime_unknown_error",
            (error as Error).message
          );
    } finally {
      await fs.rm(archivePath, { force: true }).catch(() => undefined);
    }
  }

  private async activate(
    entry: LocalAiRuntimeCatalogEntry,
    stagingRoot: string,
    validation: { manifest: ResolvedLocalAiRuntime["manifest"] },
    operationId: string
  ): Promise<void> {
    const { versionRoot, runtimeDir } = this.deps.paths.getRuntimePaths(
      entry.runtimeId,
      entry.runtimeVersion
    );
    await fs.mkdir(runtimeDir, { recursive: true });

    // If the target version exists, ensure it isn't leased, then replace it.
    if (
      this.deps.coordinator.isVersionLeased(
        entry.runtimeId,
        entry.runtimeVersion
      )
    ) {
      throw new LocalAiRuntimeError(
        "runtime_busy",
        "Target version is in use by a worker.",
        true
      );
    }
    // Audit D07: a live session, worker or probe on the CURRENT active
    // version must never see an upgrade become active underneath it. The
    // swap waits beside it (durable intent) until the last lease releases —
    // the same rule the model path applies.
    const current = await this.deps.state.readActive(entry.runtimeId).catch(() => null);
    if (
      current?.runtimeVersion &&
      current.runtimeVersion !== entry.runtimeVersion &&
      this.deps.coordinator.isVersionLeased(entry.runtimeId, current.runtimeVersion)
    ) {
      const pendingRoot = path.join(runtimeDir, `.pending-${entry.runtimeVersion}`);
      await fs.rm(pendingRoot, { recursive: true, force: true });
      await renameWithRetry(stagingRoot, pendingRoot);
      await this.deps.state.writePendingActivation(entry.runtimeId, {
        schemaVersion: 1,
        runtimeVersion: entry.runtimeVersion,
        packageSha256: entry.sha256,
        operationId,
        deferredAt: new Date().toISOString(),
      });
      this.deps.coordinator.deferActivation(
        entry.runtimeId,
        entry.runtimeVersion,
        () => this.commitDeferredNativeActivation(entry, validation.manifest, pendingRoot, versionRoot, runtimeDir)
      );
      this.deferredActivations.add(grantKeyOf(operationId, entry.runtimeId));
      return;
    }
    // Audit B07: the swap and the manifest/pointer commit are one recoverable
    // step — the previous version root is backed up, not deleted, and restored
    // if anything before the pointer flip fails.
    await this.activateRecoverably(
      runtimeDir,
      versionRoot,
      entry.runtimeVersion,
      // Atomic on the same filesystem (both beneath runtimeRoot). The voice
      // runtime's native addon is loaded in a disposable probe WORKER (never
      // this main process), so no in-process file lock blocks the rename.
      () => renameWithRetry(stagingRoot, versionRoot),
      async () => {
        if (!validation.manifest) {
          throw new LocalAiRuntimeError(
            "runtime_manifest_invalid",
            "Extracted native package has no manifest."
          );
        }
        await this.deps.state.writePackageManifest(
          entry.runtimeId,
          entry.runtimeVersion,
          validation.manifest
        );
        const previous = await this.deps.state.readActive(entry.runtimeId);
        await this.deps.state.writeActive({
          schemaVersion: 1,
          runtimeId: entry.runtimeId,
          runtimeVersion: entry.runtimeVersion,
          activatedAt: new Date().toISOString(),
          packageSha256: entry.sha256,
          previousVersion: previous?.runtimeVersion,
        });
      }
    );

    // Dispose an idle worker so the next start resolves the new version.
    await this.deps.disposeIdleWorker?.(entry.runtimeId).catch(() => undefined);
  }

  /** Test/diagnostics helper: access the resolved runtime without activating. */
  async resolveForUse(
    runtimeId: LocalAiRuntimeId
  ): Promise<ResolvedLocalAiRuntime | null> {
    return this.deps.resolver.resolve(runtimeId);
  }

  /** Coordinator accessor for worker clients to register version leases. */
  getOperationCoordinator(): LocalAiRuntimeOperationCoordinator {
    return this.deps.coordinator;
  }

  // ---- install sets (computer-use design §7.8, CU-INST-13) ----

  /**
   * One consent covering the grounding runtime and a model: selects entries
   * (runtime first, then model), checks target + memory + requiresRuntime,
   * and returns a single offer with combined sizes.
   */
  async prepareInstallSet(
    runtimeIds: readonly LocalAiRuntimeId[]
  ): Promise<LocalAiRuntimeInstallSetOffer> {
    if (!this.deps.getCatalogV2) {
      throw new LocalAiRuntimeError(
        "runtime_catalog_unavailable",
        "The v2 runtime catalog is not configured in this build."
      );
    }
    const catalog = await this.deps.getCatalogV2();
    const modelIds = runtimeIds.filter((id) =>
      (LOCAL_AI_MODEL_RUNTIME_IDS as readonly string[]).includes(id)
    );
    const nativeIds = runtimeIds.filter((id) => !modelIds.includes(id));

    const entries: Array<NativeRuntimeCatalogEntryV2 | ModelCatalogEntryV2> = [];
    for (const id of nativeIds) {
      entries.push(this.selectNativeV2(catalog, id));
    }
    for (const id of modelIds) {
      const model = this.selectModelV2(catalog, id);
      // requiresRuntime: an active grounding runtime of >= minVersion must
      // be installable in the same set or already active.
      const runtimeId = model.requiresRuntime.runtimeId;
      const runtimeInSet = nativeIds.includes(runtimeId)
        ? this.selectNativeV2(catalog, runtimeId)
        : null;
      const active = await this.deps.state.readActive(runtimeId).catch(() => null);
      const runtimeVersion = runtimeInSet
        ? runtimeInSet.runtimeVersion
        : active?.runtimeVersion ?? null;
      if (
        !runtimeVersion ||
        semver.lt(runtimeVersion, model.requiresRuntime.minVersion)
      ) {
        throw new LocalAiRuntimeError(
          "runtime_dependency_missing",
          `${id} requires ${runtimeId} >= ${model.requiresRuntime.minVersion}; include the runtime in the same install set.`
        );
      }
      // Memory floor (CU-INST-18).
      const totalMemory = (this.deps.totalMemoryBytes ?? os.totalmem)();
      if (totalMemory < model.minSystemMemoryBytes) {
        throw new LocalAiRuntimeError(
          "runtime_insufficient_memory",
          `${id} requires at least ${model.minSystemMemoryBytes} bytes of system memory.`
        );
      }
      entries.push(model);
    }

    const operationId = randomUUID();
    const consentToken = randomUUID();
    const expiresAt = Date.now() + RUNTIME_CONSENT_TTL_MS;
    this.setGrants.set(operationId, {
      operationId,
      entries: entries.map((entry) => ({
        runtimeId: entry.runtimeId,
        runtimeVersion: entry.runtimeVersion,
        identityHash:
          entry.packageKind === "model" ? entry.manifestSha256 : entry.sha256,
      })),
      consentToken,
      expiresAt,
    });
    const offers = entries.map((entry) => ({
      runtimeId: entry.runtimeId,
      runtimeVersion: entry.runtimeVersion,
      downloadSizeBytes:
        entry.packageKind === "model"
          ? entry.downloadSizeBytes
          : entry.archiveSizeBytes,
      installedSizeBytes: entry.installedSizeBytes,
      identityHash:
        entry.packageKind === "model" ? entry.manifestSha256 : entry.sha256,
    }));
    return {
      operationId,
      entries: offers,
      totalDownloadBytes: offers.reduce((s, o) => s + o.downloadSizeBytes, 0),
      totalInstalledBytes: offers.reduce((s, o) => s + o.installedSizeBytes, 0),
      consentToken,
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  /**
   * Install a consented set: runtime first, then model, each pipeline under
   * its own coordinator operation. If the runtime fails the model is not
   * attempted; if the model fails the runtime stays installed for reuse.
   */
  async installSet(
    input: LocalAiRuntimeInstallSetRequest
  ): Promise<LocalAiRuntimeInstallSetResult> {
    const grant = this.validateSetGrant(input);
    const installed: Array<{ runtimeId: LocalAiRuntimeId; runtimeVersion: string; activated: boolean }> = [];
    for (const entryGrant of grant.entries) {
      try {
        const lease = this.deps.coordinator.acquire(entryGrant.runtimeId, grant.operationId);
        const reused = await this.installSetEntry(entryGrant, grant.operationId, lease);
        if (reused) {
          // Audit F12/B07: measured healthy and byte-identical to consent.
          installed.push({ runtimeId: entryGrant.runtimeId, runtimeVersion: entryGrant.runtimeVersion, activated: true });
          continue;
        }
      } catch (error) {
        // Audit R07: a later entry that is busy reports typed partial progress
        // instead of throwing away the entries already installed.
        return {
          operationId: grant.operationId,
          installed,
          failedRuntimeId: entryGrant.runtimeId,
          errorCode: error instanceof LocalAiRuntimeError ? error.code : "runtime_unknown_error",
        };
      } finally {
        this.deps.coordinator.release(grant.operationId);
      }
      installed.push({
        runtimeId: entryGrant.runtimeId,
        runtimeVersion: entryGrant.runtimeVersion,
        // Audit F12: a deferred activation is PREPARED, not active.
        activated: !this.wasActivationDeferred(grant.operationId, entryGrant.runtimeId),
      });
    }
    this.setGrants.delete(grant.operationId);
    return { operationId: grant.operationId, installed };
  }

  /** Returns true when an already-active healthy runtime was reused (nothing installed). */
  private async installSetEntry(
    entryGrant: SetConsentGrant["entries"][number],
    operationId: string,
    lease: RuntimeOperationLease
  ): Promise<boolean> {
    if (isModelRuntimeId(entryGrant.runtimeId)) {
      await this.runModelPipeline(entryGrant.runtimeId, entryGrant.runtimeVersion, entryGrant.identityHash, operationId, lease);
      return false;
    }
    if (this.deps.getCatalogV2) {
      return this.installNativeV2(entryGrant, operationId, lease);
    }
    // No v2 catalog configured (legacy composition): v1 path with version-only binding.
    const catalog = await this.deps.catalog.getCatalog();
    const entry = this.deps.compatibility.selectEntry(catalog, entryGrant.runtimeId, this.deps.target);
    if (entry.runtimeVersion !== entryGrant.runtimeVersion) {
      throw new LocalAiRuntimeError("runtime_manifest_invalid", "Catalog changed between consent and install.");
    }
    await this.runPipeline(entry, operationId, lease);
    return false;
  }

  /** Audit A14: install-set natives install from the SAME v2 catalog the consent was prepared from. */
  private async installNativeV2(
    entryGrant: SetConsentGrant["entries"][number],
    operationId: string,
    lease: RuntimeOperationLease
  ): Promise<boolean> {
    const catalogV2 = await this.deps.getCatalogV2?.();
    if (!catalogV2) {
      throw new LocalAiRuntimeError("runtime_catalog_unavailable", "The v2 runtime catalog is not configured in this build.");
    }
    const entry = this.selectNativeV2(catalogV2, entryGrant.runtimeId);
    this.assertEntryIdentity(entryGrant.runtimeId, entryGrant.runtimeVersion, entryGrant.identityHash, entry.runtimeVersion, entry.sha256);
    if (await this.reuseHealthyActiveNative(entryGrant, entry.sha256)) {
      return true;
    }
    // v2 native entries extend the v1 shape; the proven pipeline consumes them directly.
    await this.runPipeline(entry, operationId, lease);
    return false;
  }

  /** Audit F12/B07: an identical ALREADY-ACTIVE runtime is reused, never redownloaded. */
  private async reuseHealthyActiveNative(entryGrant: { readonly runtimeId: LocalAiRuntimeId; readonly runtimeVersion: string }, sha256: string): Promise<boolean> {
    const active = await this.deps.state.readActive(entryGrant.runtimeId).catch(() => null);
    if (active?.runtimeVersion !== entryGrant.runtimeVersion) return false;
    const diagnosis = await this.deps.resolver.diagnose(entryGrant.runtimeId).catch(() => null);
    // Reuse requires a MEASURED healthy install whose active pointer carries
    // exactly the consented hash; a failed diagnosis is never healthy.
    return diagnosis?.state === "ready" && active.packageSha256 === sha256;
  }

  /** Delete every model version that is neither active, leased, nor pending. */
  async pruneInactiveVersions(runtimeId: LocalAiRuntimeId): Promise<number> {
    const active = await this.deps.state.readActive(runtimeId).catch(() => null);
    const versions = await this.deps.state.listInstalledVersions(runtimeId).catch(() => []);
    let pruned = 0;
    for (const version of versions) {
      if (active?.runtimeVersion === version) continue;
      if (this.deps.coordinator.isVersionLeased(runtimeId, version)) continue;
      const { versionRoot } = this.deps.paths.getRuntimePaths(runtimeId, version);
      if (this.deps.paths.isBeneathRuntimeRoot(versionRoot)) {
        await fs.rm(versionRoot, { recursive: true, force: true }).catch(() => undefined);
        pruned += 1;
      }
    }
    return pruned;
  }

  private selectNativeV2(
    catalog: import("@/entityTypes/localAiRuntimeTypes").LocalAiRuntimeCatalogV2,
    runtimeId: LocalAiRuntimeId
  ): NativeRuntimeCatalogEntryV2 {
    const candidates = catalog.runtimes.filter(
      (e) => e.runtimeId === runtimeId && e.packageKind === "native_runtime"
    );
    if (candidates.length === 0) {
      throw new LocalAiRuntimeError(
        "runtime_catalog_target_missing",
        `No ${runtimeId} entry in the v2 catalog.`
      );
    }
    // Audit A14: full target compatibility (platform, arch, Electron version,
    // Node ABI, app-version window) — never "first matching id".
    const target = this.deps.target;
    const compatible = candidates.filter(
      (entry): entry is NativeRuntimeCatalogEntryV2 =>
        entry.platform === target.platform &&
        entry.arch === target.arch &&
        entry.electronVersion === target.electronVersion &&
        entry.nodeModuleAbi === target.nodeModuleAbi &&
        semver.satisfies(target.appVersion, `>=${entry.minAppVersion}`) &&
        (!entry.maxAppVersion ||
          semver.satisfies(target.appVersion, `<=${entry.maxAppVersion}`))
    );
    if (compatible.length === 0) {
      throw new LocalAiRuntimeError(
        "runtime_catalog_target_missing",
        `No ${runtimeId} entry compatible with ${target.platform}-${target.arch} ` +
          `electron ${target.electronVersion} abi ${target.nodeModuleAbi} ` +
          `app ${target.appVersion}.`
      );
    }
    // Newest compatible version.
    compatible.sort((a, b) => semver.rcompare(a.runtimeVersion, b.runtimeVersion));
    return compatible[0];
  }

  private selectModelV2(
    catalog: import("@/entityTypes/localAiRuntimeTypes").LocalAiRuntimeCatalogV2,
    runtimeId: LocalAiRuntimeId
  ): ModelCatalogEntryV2 {
    // Audit B06: the complete tuple is validated against the runtime that
    // resolves for THIS target and ABI (see LocalAiRuntimeModelSelection).
    return selectCompatibleModelV2(catalog, runtimeId, this.deps.target);
  }

  private validateSetGrant(
    input: LocalAiRuntimeInstallSetRequest
  ): SetConsentGrant {
    const grant = this.setGrants.get(input.operationId);
    if (!grant) {
      throw new LocalAiRuntimeError(
        "runtime_download_denied",
        "Unknown or expired install-set offer."
      );
    }
    // Expiry limits when the install may START, not how long a multi-GB
    // download may take (§7.8).
    if (Date.now() > grant.expiresAt) {
      this.setGrants.delete(input.operationId);
      throw new LocalAiRuntimeError(
        "runtime_download_denied",
        "Install-set offer expired."
      );
    }
    if (grant.consentToken !== input.consentToken) {
      throw new LocalAiRuntimeError(
        "runtime_download_denied",
        "Install-set request does not match the offer."
      );
    }
    // One-use offer (audit A13): consumed at validation so a replayed
    // consent can never start a second install.
    this.setGrants.delete(input.operationId);
    return grant;
  }

  /**
   * Identity binding (audit A13): the consented entry must match the
   * catalog's CURRENT artifact byte-for-byte identity — same version with a
   * changed hash means the artifact was replaced after consent and the
   * install must fail BEFORE any download.
   */
  private assertEntryIdentity(
    runtimeId: LocalAiRuntimeId,
    consentedVersion: string,
    consentedHash: string,
    currentVersion: string,
    currentHash: string
  ): void {
    if (
      consentedVersion !== currentVersion ||
      consentedHash !== currentHash
    ) {
      throw new LocalAiRuntimeError(
        "runtime_manifest_invalid",
        `Catalog artifact for ${runtimeId} changed between consent and install.`
      );
    }
  }

  /** Model pipeline (§7.5): manifest-first file-set download → validate → activate. */
  private async runModelPipeline(
    runtimeId: LocalAiRuntimeId,
    runtimeVersion: string,
    identityHash: string,
    operationId: string,
    lease: { controller: AbortController }
  ): Promise<void> {
    if (!this.deps.getCatalogV2 || !this.deps.fileSetDownload) {
      throw new LocalAiRuntimeError(
        "runtime_catalog_unavailable",
        "Model installs are not configured in this build."
      );
    }
    const catalog = await this.deps.getCatalogV2();
    const entry = this.selectModelV2(catalog, runtimeId);
    this.assertEntryIdentity(
      runtimeId,
      runtimeVersion,
      identityHash,
      entry.runtimeVersion,
      entry.manifestSha256
    );
    // Audit R07: never install a model on a native dependency whose activation
    // was deferred — the runtime it needs is not active yet.
    const requiredRuntimeId: LocalAiRuntimeId = entry.requiresRuntime.runtimeId;
    if (this.deps.coordinator.hasPendingActivation(requiredRuntimeId)) {
      throw new LocalAiRuntimeError(
        "runtime_busy",
        `The ${requiredRuntimeId} runtime activation is deferred; the model cannot use it yet.`,
        true
      );
    }
    await this.deps.paths.ensureOperationDirectories();
    const { stagingRoot } = this.deps.paths.createOperationPaths(operationId);
    try {
      const result = await this.deps.fileSetDownload.download({
        operationId,
        entry,
        stagingRoot,
        signal: lease.controller.signal,
        onProgress: (progress) => this.deps.publishProgress(progress),
      });
      if (result.files.length !== entry.files.length) {
        throw new LocalAiRuntimeError(
          "runtime_manifest_invalid",
          "Downloaded file set does not match the catalog entry."
        );
      }
      // Validate the producer manifest from staging.
      const manifestPath = path.join(stagingRoot, "manifest.json");
      const manifestRaw = JSON.parse(
        await fs.readFile(manifestPath, "utf8")
      ) as unknown;
      // Audit B05: accept the host shape or the producer's canonical document
      // through validated conversion.
      const manifest = parseInstalledGroundingModelManifest(manifestRaw);
      if (
        manifest.runtimeId !== entry.runtimeId ||
        manifest.runtimeVersion !== entry.runtimeVersion ||
        manifest.groundingAdapterId !== entry.groundingAdapterId ||
        manifest.preprocessingRevision !== entry.preprocessingRevision ||
        manifest.decodingRevision !== entry.decodingRevision ||
        manifest.calibrationRevision !== entry.calibrationRevision
      ) {
        throw new LocalAiRuntimeError(
          "runtime_model_manifest_invalid",
          "Model manifest does not match the catalog entry identity."
        );
      }
      // Activate: atomic rename into the version root + active.json flip.
      const { versionRoot, runtimeDir } = this.deps.paths.getRuntimePaths(
        entry.runtimeId,
        entry.runtimeVersion
      );
      await fs.mkdir(runtimeDir, { recursive: true });
      if (this.deps.coordinator.isVersionLeased(entry.runtimeId, entry.runtimeVersion)) {
        throw new LocalAiRuntimeError(
          "runtime_busy",
          "Target model version is in use by a worker.",
          true
        );
      }
      // Audit A15: a worker holding the CURRENT active version must not see
      // its bytes vanish under a same/new install — defer the activation
      // until every lease on the runtime is released, staging preserved.
      const active = await this.deps.state.readActive(entry.runtimeId).catch(() => null);
      if (
        active?.runtimeVersion &&
        this.deps.coordinator.isVersionLeased(entry.runtimeId, active.runtimeVersion)
      ) {
        const pendingRoot = path.join(runtimeDir, `.pending-${entry.runtimeVersion}`);
        await fs.rm(pendingRoot, { recursive: true, force: true });
        await renameWithRetry(stagingRoot, pendingRoot);
        // Audit B07: the intent is durable BEFORE the deferral so a restart
        // can reconcile a swap that never ran or half ran.
        await this.deps.state.writePendingActivation(entry.runtimeId, {
          schemaVersion: 1,
          runtimeVersion: entry.runtimeVersion,
          packageSha256: entry.manifestSha256,
          operationId,
          deferredAt: new Date().toISOString(),
        });
        this.deps.coordinator.deferActivation(
          entry.runtimeId,
          entry.runtimeVersion,
          () => this.commitDeferredActivation(entry, manifest, pendingRoot, versionRoot, runtimeDir)
        );
        this.deferredActivations.add(grantKeyOf(operationId, entry.runtimeId));
        return; // activated later, when leases drop (CU-INST-16)
      }
      // Audit B07: probe, manifest and pointer commit as ONE recoverable step;
      // the previous bytes stay in the backup until the pointer has flipped.
      await this.activateRecoverably(
        runtimeDir,
        versionRoot,
        entry.runtimeVersion,
        () => renameWithRetry(stagingRoot, versionRoot),
        async () => {
          await this.probeModelBeforeActivation(entry, versionRoot, manifest);
          // Audit B05: a model record is persisted with the model schema,
          // never cast into the native package-manifest type.
          await this.deps.state.writeModelManifest(
            entry.runtimeId,
            entry.runtimeVersion,
            manifest
          );
          await this.activateModelPointer(entry, manifest);
        }
      );
      // Audit F13: activation succeeded — the installed staging bytes are
      // authoritative, so drop the crash-durable cache names for them.
      if (this.deps.fileSetDownload && "dropVerifiedCache" in this.deps.fileSetDownload) {
        await (this.deps.fileSetDownload as unknown as {
          dropVerifiedCache(files: readonly { sha256: string }[]): Promise<void>;
        }).dropVerifiedCache(entry.files).catch(() => undefined);
      }
      // Superseded model versions are pruned after a successful update
      // (§7.8): rollback means downloading again.
      await this.pruneInactiveVersions(entry.runtimeId).catch(() => undefined);
    } catch (error) {
      // Audit A16: completed verified files survive a failed operation —
      // rename them back to their content-addressed .part cache so a retry
      // transfers zero bytes for them.
      await this.retainedPartsFromStaging(operationId, stagingRoot).catch(
        () => undefined
      );
      await fs.rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
      throw error instanceof LocalAiRuntimeError
        ? error
        : new LocalAiRuntimeError("runtime_unknown_error", (error as Error).message);
    }
  }

  /** Version ids whose activation was deferred this session (audit F12). */
  private readonly deferredActivations = new Set<string>();

  /** Whether an install-set entry's activation was deferred (audit F12). */
  wasActivationDeferred(operationId: string, runtimeId: LocalAiRuntimeId): boolean {
    return this.deferredActivations.has(grantKeyOf(operationId, runtimeId));
  }

  /** active.json flip + manifest index write for a model version. */
  /**
   * Audit B07: recoverable activation. `swap` moves the new bytes into the
   * version root (the existing root is backed up first, never deleted);
   * `commit` persists the manifest and flips the pointer. The backup is
   * removed only after commit succeeds and restored on ANY failure, so
   * working bytes survive a probe, manifest or pointer failure.
   */
  private async activateRecoverably(
    runtimeDir: string,
    versionRoot: string,
    version: string,
    swap: () => Promise<void>,
    commit: () => Promise<void>
  ): Promise<void> {
    const backupRoot = path.join(runtimeDir, `.backup-${version}`);
    const existing = await fs.stat(versionRoot).then(
      () => true,
      () => false
    );
    if (existing) {
      await fs.rm(backupRoot, { recursive: true, force: true });
      await renameWithRetry(versionRoot, backupRoot);
    }
    try {
      await swap();
      await commit();
    } catch (error) {
      await fs.rm(versionRoot, { recursive: true, force: true }).catch(() => undefined);
      if (existing) {
        await renameWithRetry(backupRoot, versionRoot).catch(() => undefined);
      }
      throw error;
    }
    if (existing) {
      await fs.rm(backupRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Audit B07: the model must load before it becomes active. */
  private async probeModelBeforeActivation(
    entry: ModelCatalogEntryV2,
    versionRoot: string,
    manifest: InstalledGroundingModelManifest
  ): Promise<void> {
    const probe = this.deps.probeModel;
    if (probe) {
      // Audit R07: the probe is bound to a healthy model + runtime pair: the
      // required native runtime must resolve, and its version is leased for
      // the duration of the probe so an upgrade cannot swap underneath it.
      const requiredRuntimeId: LocalAiRuntimeId =
        entry.requiresRuntime?.runtimeId ?? "grounding-onnxruntime";
      const runtime = await this.resolveRequiredRuntime(requiredRuntimeId);
      if (!runtime) {
        throw new LocalAiRuntimeError(
          "runtime_dependency_missing",
          `The ${requiredRuntimeId} runtime required by ${entry.runtimeId} is not resolvable.`
        );
      }
      this.deps.coordinator.acquireVersionLease(
        requiredRuntimeId,
        runtime.runtimeVersion
      );
      try {
        // Audit D05: at this point the version directory still holds the
        // PRODUCER manifest.json; the probe gets the validated candidate record.
        const ok = await probe({
          runtimeId: entry.runtimeId,
          runtimeVersion: entry.runtimeVersion,
          versionRoot,
          manifestSha256: entry.manifestSha256,
          manifest,
          runtime: {
            runtimeId: requiredRuntimeId,
            runtimeVersion: runtime.runtimeVersion,
          },
        });
        if (!ok) {
          throw new LocalAiRuntimeError(
            "runtime_health_check_failed",
            "Installed model failed its activation probe."
          );
        }
      } finally {
        this.deps.coordinator.releaseVersionLease(
          requiredRuntimeId,
          runtime.runtimeVersion
        );
      }
      return;
    }
    if (!(await this.modelFilesMatch(versionRoot, entry.files))) {
      throw new LocalAiRuntimeError(
        "runtime_manifest_invalid",
        "Installed model file set is incomplete or truncated before activation."
      );
    }
  }

  /**
   * Resolve the native runtime a model depends on. A real resolver measures
   * the install; a composition without one (legacy/test stub) falls back to
   * the active pointer so the probe still knows which version it is bound to.
   */
  private async resolveRequiredRuntime(
    runtimeId: LocalAiRuntimeId
  ): Promise<{ runtimeId: LocalAiRuntimeId; runtimeVersion: string } | null> {
    const resolver = this.deps.resolver as unknown as {
      resolve?: (
        id: LocalAiRuntimeId
      ) => Promise<ResolvedLocalAiRuntime | null>;
    };
    if (typeof resolver.resolve === "function") {
      const resolved = await resolver.resolve(runtimeId).catch(() => null);
      return resolved
        ? { runtimeId, runtimeVersion: resolved.runtimeVersion }
        : null;
    }
    const active = await this.deps.state.readActive(runtimeId).catch(() => null);
    return active
      ? { runtimeId, runtimeVersion: active.runtimeVersion }
      : null;
  }

  /** Byte-length (and presence) check for every file of a model set. */
  private async modelFilesMatch(
    root: string,
    files: readonly { path: string; sizeBytes: number }[]
  ): Promise<boolean> {
    for (const file of files) {
      const size = await fs.stat(path.join(root, file.path)).then(
        (stat) => stat.size,
        () => null
      );
      if (size === null || size !== file.sizeBytes) return false;
    }
    return true;
  }

  /** Audit B07: the deferred swap — recoverable, probe-gated, then the record clears. */
  private async commitDeferredActivation(
    entry: ModelCatalogEntryV2,
    manifest: InstalledGroundingModelManifest,
    pendingRoot: string,
    versionRoot: string,
    runtimeDir: string
  ): Promise<void> {
    try {
      await this.activateRecoverably(
        runtimeDir,
        versionRoot,
        entry.runtimeVersion,
        () => renameWithRetry(pendingRoot, versionRoot),
        async () => {
          await this.probeModelBeforeActivation(entry, versionRoot, manifest);
          await this.deps.state.writeModelManifest(
            entry.runtimeId,
            entry.runtimeVersion,
            manifest
          );
          await this.activateModelPointer(entry, manifest);
        }
      );
    } catch (error) {
      // The staged bytes failed or were rolled back; nothing is left to
      // reconcile, so the durable intent must not survive.
      await this.deps.state.clearPendingActivation(entry.runtimeId).catch(() => undefined);
      throw error;
    }
    await this.deps.state.clearPendingActivation(entry.runtimeId);
  }

  /**
   * Audit B07: complete deferred activations a restart interrupted. A record
   * whose pending bytes are gone is stale and cleared; a record whose versions
   * are still leased waits; otherwise the pending bytes are committed.
   */
  async reconcilePendingActivations(): Promise<void> {
    const readPending = this.deps.state.readPendingActivation;
    if (typeof readPending !== "function") return;
    for (const runtimeId of LOCAL_AI_RUNTIME_IDS_V2) {
      // Audit F09: one runtime's invalid manifest or failed commit must never
      // prevent the later recoveries.
      try {
        await this.reconcilePendingActivation(runtimeId, readPending);
      } catch (error) {
        console.warn(`[local-ai-runtime] pending activation reconcile failed for ${runtimeId}:`, error instanceof Error ? error.message : error);
      }
    }
  }

  private async reconcilePendingActivation(
    runtimeId: LocalAiRuntimeId,
    readPending: (runtimeId: LocalAiRuntimeId) => Promise<PendingActivationRecord | null>
  ): Promise<void> {
    const coordinator = this.deps.coordinator;
    // Audit R07: never race an in-flight deferred commit, and never bypass the
    // per-runtime operation lock.
    await coordinator.waitForPendingActivation(runtimeId);
    const operationId = `reconcile-${randomUUID()}`;
    try {
      coordinator.acquire(runtimeId, operationId);
    } catch {
      return; // busy: leave the durable intent for later
    }
    try {
      const record = await readPending.call(this.deps.state, runtimeId).catch(() => null);
      if (!record) {
        // Audit R07: a crash after the backup rename but before the swap left
        // no record; the old bytes are restored from their `.backup-<v>` slot.
        await this.recoverOrphanBackups(runtimeId);
        coordinator.clearPendingActivation(runtimeId);
        return;
      }
      const { runtimeDir, versionRoot } = this.deps.paths.getRuntimePaths(runtimeId, record.runtimeVersion);
      const pendingRoot = path.join(runtimeDir, `.pending-${record.runtimeVersion}`);
      const swapped = record.phase === "swapped";
      const sourceRoot = swapped ? versionRoot : pendingRoot;
      const sourceExists = await fs.stat(sourceRoot).then(() => true, () => false);
      if (!sourceExists) {
        await this.clearPendingIntent(runtimeId);
        return;
      }
      if (await this.activationBlockedByLease(runtimeId, record.runtimeVersion)) return;
      const manifestRaw = await fs.readFile(path.join(sourceRoot, "manifest.json"), "utf8");
      // Audit D07: native runtimes defer too; each kind commits with its own
      // manifest schema.
      if (!isModelRuntimeId(runtimeId)) {
        await this.commitPendingNative(runtimeId, record, manifestRaw, sourceRoot, versionRoot, runtimeDir, swapped);
        coordinator.clearPendingActivation(runtimeId);
        return;
      }
      const manifest = parseInstalledGroundingModelManifest(JSON.parse(manifestRaw) as unknown);
      // Audit R07: staged bytes are re-verified against the durable record
      // before they may become active — a tampered set is never activated.
      if (!(await this.verifyStagedModel(record, sourceRoot, manifestRaw, manifest))) {
        await fs.rm(pendingRoot, { recursive: true, force: true }).catch(() => undefined);
        if (swapped) {
          await fs.rm(versionRoot, { recursive: true, force: true }).catch(() => undefined);
        }
        await this.clearPendingIntent(runtimeId);
        return;
      }
      const entry = {
        runtimeId,
        runtimeVersion: record.runtimeVersion,
        manifestSha256: record.packageSha256,
        files: manifest.files.map((file) => ({ path: file.path, sizeBytes: file.sizeBytes, sha256: file.sha256 })),
      } as unknown as ModelCatalogEntryV2;
      if (swapped) {
        await this.commitSwappedModel(runtimeId, entry, manifest, versionRoot);
      } else {
        await this.commitDeferredActivation(entry, manifest, pendingRoot, versionRoot, runtimeDir);
      }
      coordinator.clearPendingActivation(runtimeId);
    } finally {
      coordinator.release(operationId);
    }
  }

  /** Clear a durable + in-memory pending intent (success or unrecoverable). */
  private async clearPendingIntent(runtimeId: LocalAiRuntimeId): Promise<void> {
    this.deps.coordinator.clearPendingActivation(runtimeId);
    await this.deps.state.clearPendingActivation(runtimeId).catch(() => undefined);
  }

  /**
   * Audit R07: restore an old version whose bytes were moved aside by a swap
   * that never completed. A backup is only restored when no bytes occupy the
   * version root; otherwise it is stale and removed.
   */
  private async recoverOrphanBackups(runtimeId: LocalAiRuntimeId): Promise<void> {
    const runtimeDir = this.deps.paths.getRuntimeDir(runtimeId);
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(runtimeDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || !entry.name.startsWith(".backup-")) continue;
      const version = entry.name.slice(".backup-".length);
      if (semver.valid(version) === null) continue;
      const backupRoot = path.join(runtimeDir, entry.name);
      const { versionRoot } = this.deps.paths.getRuntimePaths(runtimeId, version);
      const occupied = await fs.stat(versionRoot).then(() => true, () => false);
      if (occupied) {
        await fs.rm(backupRoot, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }
      await renameWithRetry(backupRoot, versionRoot).catch(() => undefined);
    }
  }

  /**
   * Audit R07: a swapped record only has manifest/pointer left to commit. The
   * bytes are already in the version root and were verified by the caller.
   */
  private async commitSwappedModel(
    runtimeId: LocalAiRuntimeId,
    entry: ModelCatalogEntryV2,
    manifest: InstalledGroundingModelManifest,
    versionRoot: string
  ): Promise<void> {
    try {
      await this.probeModelBeforeActivation(entry, versionRoot, manifest);
      await this.deps.state.writeModelManifest(runtimeId, entry.runtimeVersion, manifest);
      await this.activateModelPointer(entry, manifest);
    } catch (error) {
      await this.clearPendingIntent(runtimeId);
      throw error;
    }
    await this.clearPendingIntent(runtimeId);
  }

  /** Verify the staged manifest and every file match the durable record. */
  private async verifyStagedModel(
    record: PendingActivationRecord,
    sourceRoot: string,
    manifestRaw: string,
    manifest: InstalledGroundingModelManifest
  ): Promise<boolean> {
    const manifestSha = createHash("sha256")
      .update(Buffer.from(manifestRaw, "utf8"))
      .digest("hex");
    if (manifestSha !== record.packageSha256) return false;
    for (const file of manifest.files) {
      const filePath = path.join(sourceRoot, file.path);
      const size = await fs.stat(filePath).then((stat) => stat.size, () => null);
      if (size === null || size !== file.sizeBytes) return false;
      const bytes = await fs.readFile(filePath).catch(() => null);
      if (!bytes) return false;
      const hash = createHash("sha256").update(bytes).digest("hex");
      if (hash !== file.sha256) return false;
    }
    return true;
  }


  /** A pending or active version still leased by a worker blocks its commit. */
  private async activationBlockedByLease(runtimeId: LocalAiRuntimeId, pendingVersion: string): Promise<boolean> {
    if (this.deps.coordinator.isVersionLeased(runtimeId, pendingVersion)) return true;
    const active = await this.deps.state.readActive(runtimeId).catch(() => null);
    return !!active?.runtimeVersion && this.deps.coordinator.isVersionLeased(runtimeId, active.runtimeVersion);
  }

  private async commitPendingNative(
    runtimeId: LocalAiRuntimeId,
    record: PendingActivationRecord,
    manifestRaw: string,
    sourceRoot: string,
    versionRoot: string,
    runtimeDir: string,
    swapped = false
  ): Promise<void> {
    const nativeManifest = localAiRuntimePackageManifestSchema.safeParse(JSON.parse(manifestRaw) as unknown);
    if (!nativeManifest.success || nativeManifest.data.runtimeVersion !== record.runtimeVersion) {
      await this.clearPendingIntent(runtimeId);
      return;
    }
    if (swapped) {
      await this.commitSwappedNative(runtimeId, record, nativeManifest.data, versionRoot);
      return;
    }
    await this.commitDeferredNativeActivation(
      { runtimeId, runtimeVersion: record.runtimeVersion, sha256: record.packageSha256 } as LocalAiRuntimeCatalogEntry,
      nativeManifest.data,
      sourceRoot,
      versionRoot,
      runtimeDir
    );
  }

  /** A native swap that already landed only needs its manifest/pointer commit. */
  private async commitSwappedNative(
    runtimeId: LocalAiRuntimeId,
    record: PendingActivationRecord,
    manifest: ResolvedLocalAiRuntime["manifest"],
    versionRoot: string
  ): Promise<void> {
    try {
      if (!manifest) {
        throw new LocalAiRuntimeError("runtime_manifest_invalid", "Swapped native package has no manifest.");
      }
      const health = await this.deps.health.check({
        runtime: {
          runtimeId,
          runtimeVersion: record.runtimeVersion,
          runtimeRoot: versionRoot,
          manifest,
          entryPath: manifest.entryPoint ? path.join(versionRoot, manifest.entryPoint) : undefined,
          moduleRequirePath: manifest.entryModule ? path.join(versionRoot, "package.json") : undefined,
        },
        mode: "runtime_only",
        timeoutMs: this.deps.healthCheckTimeoutMs ?? 30_000,
      });
      if (!health.ok) {
        throw new LocalAiRuntimeError(
          "runtime_health_check_failed",
          health.errorMessage ?? "Health check failed."
        );
      }
      await this.deps.state.writePackageManifest(runtimeId, record.runtimeVersion, manifest);
      const previous = await this.deps.state.readActive(runtimeId);
      await this.deps.state.writeActive({
        schemaVersion: 1,
        runtimeId,
        runtimeVersion: record.runtimeVersion,
        activatedAt: new Date().toISOString(),
        packageSha256: record.packageSha256,
        previousVersion: previous?.runtimeVersion,
      });
    } catch (error) {
      await this.clearPendingIntent(runtimeId);
      throw error;
    }
    await this.clearPendingIntent(runtimeId);
  }


  /**
   * Audit D07: the deferred native swap. The pending bytes are re-checked by
   * the runtime health probe BEFORE the pointer flips; a failed probe (or any
   * other failure) restores the previous version and clears the intent.
   */
  private async commitDeferredNativeActivation(
    entry: LocalAiRuntimeCatalogEntry,
    manifest: ResolvedLocalAiRuntime["manifest"],
    pendingRoot: string,
    versionRoot: string,
    runtimeDir: string
  ): Promise<void> {
    try {
      await this.activateRecoverably(
        runtimeDir,
        versionRoot,
        entry.runtimeVersion,
        () => renameWithRetry(pendingRoot, versionRoot),
        async () => {
          if (!manifest) {
            throw new LocalAiRuntimeError("runtime_manifest_invalid", "Pending native package has no manifest.");
          }
          const health = await this.deps.health.check({
            runtime: {
              runtimeId: entry.runtimeId,
              runtimeVersion: entry.runtimeVersion,
              runtimeRoot: versionRoot,
              manifest,
              entryPath: manifest.entryPoint ? path.join(versionRoot, manifest.entryPoint) : undefined,
              moduleRequirePath: manifest.entryModule ? path.join(versionRoot, "package.json") : undefined,
            },
            mode: "runtime_only",
            timeoutMs: this.deps.healthCheckTimeoutMs ?? 30_000,
          });
          if (!health.ok) {
            throw new LocalAiRuntimeError(
              "runtime_health_check_failed",
              health.errorMessage ?? "Health check failed."
            );
          }
          await this.deps.state.writePackageManifest(entry.runtimeId, entry.runtimeVersion, manifest);
          const previous = await this.deps.state.readActive(entry.runtimeId);
          await this.deps.state.writeActive({
            schemaVersion: 1,
            runtimeId: entry.runtimeId,
            runtimeVersion: entry.runtimeVersion,
            activatedAt: new Date().toISOString(),
            packageSha256: entry.sha256,
            previousVersion: previous?.runtimeVersion,
          });
        }
      );
    } catch (error) {
      await this.deps.state.clearPendingActivation(entry.runtimeId).catch(() => undefined);
      throw error;
    }
    await this.deps.state.clearPendingActivation(entry.runtimeId);
  }

  private async activateModelPointer(
    entry: ModelCatalogEntryV2,
    manifest: InstalledGroundingModelManifest
  ): Promise<void> {
    await this.deps.state.writeModelManifest(
      entry.runtimeId,
      entry.runtimeVersion,
      manifest
    );
    const previous = await this.deps.state.readActive(entry.runtimeId);
    await this.deps.state.writeActive({
      schemaVersion: 1,
      runtimeId: entry.runtimeId,
      runtimeVersion: entry.runtimeVersion,
      activatedAt: new Date().toISOString(),
      packageSha256: entry.manifestSha256,
      previousVersion: previous?.runtimeVersion,
    });
  }

  /**
   * Audit A16: on operation failure, move already-verified files from
   * staging back to their hash-keyed `.part` locations (O(1) renames on the
   * same volume) so a retry reuses them instead of re-downloading.
   */
  private async retainedPartsFromStaging(
    operationId: string,
    stagingRoot: string
  ): Promise<void> {
    void operationId;
    if (!this.deps.getCatalogV2) return;
    const catalog = await this.deps.getCatalogV2().catch(() => null);
    if (!catalog) return;
    // Best-effort for every model entry: match staging files by size.
    for (const runtimeId of LOCAL_AI_MODEL_RUNTIME_IDS) {
      const entry = catalog.runtimes.find(
        (e) => e.runtimeId === runtimeId && e.packageKind === "model"
      );
      if (!entry || entry.packageKind !== "model") continue;
      for (const file of entry.files) {
        const staged = path.join(stagingRoot, file.path);
        const size = await fs.stat(staged)
          .then((s) => s.size)
          .catch(() => null);
        if (size === file.sizeBytes) {
          const partPath = this.deps.paths.getResumablePartPath(file.sha256);
          await fs.mkdir(path.dirname(partPath), { recursive: true });
          await fs.rename(staged, partPath).catch(() => undefined);
        }
      }
      return; // only the entry this operation was for (operationId keyed staging)
    }
  }

}
