// Audit B07 (CU-INST-06/08–09/16–17; design §§7.7–7.9): activation is
// recoverable until bytes, manifest and pointer have all committed. An
// identical active runtime is reused only when MEASURED healthy AND its
// pointer carries the consented hash; the model is probed before it becomes
// active; the previous bytes are backed up (never deleted first) and restored
// on any failure; a deferred activation leaves a durable record that a
// restart can reconcile, and a failed one clears it.
import { describe, it, expect, beforeEach } from "vitest";
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { LocalAiRuntimeModule, type LocalAiRuntimeModuleDeps } from "@/modules/LocalAiRuntimeModule";
import { LocalAiRuntimePathService } from "@/service/localAiRuntime/LocalAiRuntimePathService";
import { LocalAiRuntimeStateStore } from "@/service/localAiRuntime/LocalAiRuntimeStateStore";
import { LocalAiRuntimeOperationCoordinator } from "@/service/localAiRuntime/LocalAiRuntimeOperationCoordinator";
import { parseLocalAiRuntimeCatalogV2 } from "@/schemas/localAiRuntime";
import { GUI_ACTOR_PREPROCESSING_REVISION } from "@/childprocess/computer-use/GuiActorPreprocessor";
import { GUI_ACTOR_DECODING_REVISION } from "@/childprocess/computer-use/GuiActorPostprocessor";
import type { ModelCatalogEntryV2, LocalAiRuntimeCatalogV2 } from "@/entityTypes/localAiRuntimeTypes";

const sha256 = (data: Buffer | string) : string => createHash("sha256").update(data).digest("hex");
const NATIVE_ID = "grounding-onnxruntime";
const MODEL_ID = "grounding-model-gui-actor-2b-int4";
const GIB = 1024 * 1024 * 1024;

function nativeEntry(): { packageKind: string; runtimeId: string; runtimeVersion: string; platform: string; arch: string; downloadUrl: string; archiveFileName: string; archiveSizeBytes: number; installedSizeBytes: number; sha256: string; electronVersion: string; nodeModuleAbi: string; minAppVersion: string; entryModule: string; executionProviders: string[]; requiredFiles: string[]; dependencies: Record<string, string>; } {
  const name = `grounding-runtime-win32-x64-1.2.0.zip`;
  return {
    packageKind: "native_runtime",
    runtimeId: NATIVE_ID,
    runtimeVersion: "1.2.0",
    platform: "win32",
    arch: "x64",
    downloadUrl: `https://releases.example/${name}`,
    archiveFileName: name,
    archiveSizeBytes: 1024,
    installedSizeBytes: 4096,
    sha256: "a".repeat(64),
    electronVersion: "43.5.1",
    nodeModuleAbi: "140",
    minAppVersion: "1.0.0",
    entryModule: "onnxruntime-node",
    executionProviders: ["dml", "cpu"],
    requiredFiles: ["manifest.json"],
    dependencies: {},
  };
}

/** A producer-shaped on-disk manifest (audit B05) listing one weights file. */
function producerManifest(version: string, weights: Buffer): string {
  return JSON.stringify({
    packageKind: "grounding-model",
    runtimeId: MODEL_ID,
    version,
    upstream: {
      modelId: "microsoft/GUI-Actor-2B-Qwen2-VL",
      revision: "pin",
      licence: "mit",
      baseModel: { modelId: "Qwen/Qwen2-VL-2B-Instruct", licence: "apache-2.0" },
    },
    identity: {
      groundingContractVersion: 1,
      adapterId: "gui-actor-onnx",
      architecture: "gui-actor-2b-qwen2vl",
      manifestVersion: 1,
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: GUI_ACTOR_DECODING_REVISION,
      calibrationRevision: "c1",
    },
    graphs: [{ name: "pointer_head.onnx", inputs: ["image_pad_hidden"], outputs: ["attention_scores"] }],
    executionProviders: ["cpu"],
    files: [{ path: "weights.bin", bytes: weights.length, sha256: sha256(weights) }],
    licences: [{ component: "GUI-Actor weights", licence: "mit", noticePath: "LICENSES/GUI-ACTOR" }],
  });
}

function modelEntry(version: string, weights: Buffer): ModelCatalogEntryV2 {
  const manifest = producerManifest(version, weights);
  const files = [
    { path: "manifest.json", url: "https://m.example/manifest.json", sizeBytes: Buffer.byteLength(manifest), sha256: sha256(manifest) },
    { path: "weights.bin", url: "https://m.example/weights.bin", sizeBytes: weights.length, sha256: sha256(weights) },
  ];
  return {
    packageKind: "model",
    runtimeId: MODEL_ID,
    runtimeVersion: version,
    platform: "any",
    arch: "any",
    minAppVersion: "1.0.0",
    downloadSizeBytes: files.reduce((sum, f) => sum + f.sizeBytes, 0),
    installedSizeBytes: files.reduce((sum, f) => sum + f.sizeBytes, 0) + 1024,
    minSystemMemoryBytes: GIB,
    groundingContractVersion: 1,
    groundingAdapterId: "gui-actor-onnx",
    groundingAdapterVersion: "1.0.0",
    modelArchitecture: "gui-actor-2b-qwen2vl",
    modelManifestVersion: 1,
    preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
    decodingRevision: GUI_ACTOR_DECODING_REVISION,
    calibrationRevision: "c1",
    requiresRuntime: { runtimeId: "grounding-onnxruntime", minVersion: "1.0.0" },
    supportedExecutionProviders: ["cpu"],
    license: { model: "MIT", baseModel: "Apache-2.0", baseModelId: "Qwen/Qwen2-VL-2B-Instruct" },
    manifestSha256: sha256(manifest),
    files,
  } as unknown as ModelCatalogEntryV2;
}

/** Seed a prior install of `version` whose weights are `old`. */
async function seedPriorInstall(paths: LocalAiRuntimePathService, state: LocalAiRuntimeStateStore, version: string, old: Buffer): Promise<void> {
  const entry = modelEntry(version, old);
  const { versionRoot } = paths.getRuntimePaths(MODEL_ID, version);
  await mkdir(versionRoot, { recursive: true });
  await writeFile(path.join(versionRoot, "manifest.json"), producerManifest(version, old));
  await writeFile(path.join(versionRoot, "weights.bin"), old);
  const { parseInstalledGroundingModelManifest } = await import("@/service/localAiRuntime/LocalAiRuntimeModelManifestAdapter");
  await state.writeModelManifest(MODEL_ID, version, parseInstalledGroundingModelManifest(JSON.parse(producerManifest(version, old))));
  await state.writeActive({
    schemaVersion: 1,
    runtimeId: MODEL_ID,
    runtimeVersion: version,
    activatedAt: new Date().toISOString(),
    packageSha256: entry.manifestSha256,
  });
}

function buildModule(options: {
  paths: LocalAiRuntimePathService;
  state: LocalAiRuntimeStateStore;
  coordinator: LocalAiRuntimeOperationCoordinator;
  entries: unknown[];
  probeModel?: LocalAiRuntimeModuleDeps["probeModel"];
  diagnose?: () => Promise<{ state: string }>;
  nativeDownload?: () => Promise<never>;
}): { mod: LocalAiRuntimeModule; downloads: () => number; } {
  const catalog = parseLocalAiRuntimeCatalogV2({
    schemaVersion: 2,
    catalogVersion: "1.0.0",
    releaseTag: "r1",
    publishedAt: "2026-10-12T00:00:00Z",
    runtimes: options.entries,
  }).catalog;
  let downloads = 0;
  const mod = new LocalAiRuntimeModule({
    paths: options.paths,
    state: options.state,
    catalog: { getCatalog: async () => { throw new Error("v1 must not be used"); } } as never,
    compatibility: {} as never,
    download: {
      download: () => {
        downloads++;
        return Promise.reject(new Error("native pipeline reached: reuse did not apply"));
      },
    } as never,
    resolver: { diagnose: options.diagnose ?? (async () : Promise<{ state: string; }> => ({ state: "not_installed" })) } as never,
    coordinator: options.coordinator,
    health: { check: async () => ({ ok: true }) } as never,
    target: { platform: "win32", arch: "x64", electronVersion: "43.5.1", nodeModuleAbi: "140", appVersion: "1.1.0" },
    publishProgress: (): void => undefined,
    getCatalogV2: async (): Promise<LocalAiRuntimeCatalogV2> => catalog,
    totalMemoryBytes: (): number => 16 * GIB,
    probeModel: options.probeModel,
    fileSetDownload: {
      download: async ({ entry, stagingRoot }: { entry: ModelCatalogEntryV2; stagingRoot: string }) => {
        const manifest = producerManifest(entry.runtimeVersion, Buffer.from("NEW-weights"));
        await mkdir(stagingRoot, { recursive: true });
        await writeFile(path.join(stagingRoot, "manifest.json"), manifest);
        await writeFile(path.join(stagingRoot, "weights.bin"), "NEW-weights");
        return {
          totalBytes: entry.downloadSizeBytes,
          files: entry.files.map((f) => ({ path: f.path, sha256: f.sha256, sizeBytes: f.sizeBytes })),
        };
      },
    } as never,
  });
  return { mod, downloads: () => downloads };
}

describe("B07: install-set reuse needs measured health and the consented hash", () => {
  let root: string;
  let paths: LocalAiRuntimePathService;
  let state: LocalAiRuntimeStateStore;
  let coordinator: LocalAiRuntimeOperationCoordinator;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "cu-activation-"));
    paths = new LocalAiRuntimePathService(root);
    state = new LocalAiRuntimeStateStore(paths);
    coordinator = new LocalAiRuntimeOperationCoordinator();
    await state.writeActive({
      schemaVersion: 1,
      runtimeId: NATIVE_ID,
      runtimeVersion: "1.2.0",
      activatedAt: new Date().toISOString(),
      packageSha256: "a".repeat(64),
    });
  });

  it("the reproduced defect: a failed diagnosis is never healthy reuse", async () => {
    const { mod, downloads } = buildModule({ paths, state, coordinator, entries: [nativeEntry()], diagnose: async () => { throw new Error("diagnosis failed"); } });
    const offer = await mod.prepareInstallSet([NATIVE_ID]);
    const result = await mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(downloads()).toBe(1);
    expect(result.failedRuntimeId).toBe(NATIVE_ID);
    await rm(root, { recursive: true, force: true });
  });

  it("a same-version reinstall whose pointer carries other bytes is not reused", async () => {
    await state.writeActive({ schemaVersion: 1, runtimeId: NATIVE_ID, runtimeVersion: "1.2.0", activatedAt: new Date().toISOString(), packageSha256: "b".repeat(64) });
    const { mod, downloads } = buildModule({ paths, state, coordinator, entries: [nativeEntry()], diagnose: async () => ({ state: "ready" }) });
    const offer = await mod.prepareInstallSet([NATIVE_ID]);
    await mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(downloads()).toBe(1);
    await rm(root, { recursive: true, force: true });
  });

  it("a measured-healthy, byte-identical runtime is reused without a download", async () => {
    const { mod, downloads } = buildModule({ paths, state, coordinator, entries: [nativeEntry()], diagnose: async () => ({ state: "ready" }) });
    const offer = await mod.prepareInstallSet([NATIVE_ID]);
    const result = await mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(downloads()).toBe(0);
    expect(result.installed[0]).toMatchObject({ runtimeId: NATIVE_ID, activated: true });
    await rm(root, { recursive: true, force: true });
  });
});

describe("B07: model activation is recoverable", () => {
  let root: string;
  let paths: LocalAiRuntimePathService;
  let state: LocalAiRuntimeStateStore;
  let coordinator: LocalAiRuntimeOperationCoordinator;
  const OLD = Buffer.from("OLD-weights");

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "cu-activation-model-"));
    paths = new LocalAiRuntimePathService(root);
    state = new LocalAiRuntimeStateStore(paths);
    coordinator = new LocalAiRuntimeOperationCoordinator();
    // The model's required runtime is installed, healthy and byte-identical,
    // so the native half of every install set is reused, never downloaded.
    await state.writeActive({ schemaVersion: 1, runtimeId: NATIVE_ID, runtimeVersion: "1.2.0", activatedAt: new Date().toISOString(), packageSha256: "a".repeat(64) });
  });

  it("a failed activation probe rolls back to the previous bytes and pointer", async () => {
    await seedPriorInstall(paths, state, "0.9.0", OLD);
    const { mod } = buildModule({ paths, state, coordinator, diagnose: async () => ({ state: "ready" }), entries: [nativeEntry(), modelEntry("0.9.0", OLD)], probeModel: async () => false });
    const offer = await mod.prepareInstallSet([NATIVE_ID, MODEL_ID]);
    const result = await mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(result.errorCode).toBe("runtime_health_check_failed");
    const { versionRoot, runtimeDir } = paths.getRuntimePaths(MODEL_ID, "0.9.0");
    expect(await readFile(path.join(versionRoot, "weights.bin"), "utf8")).toBe("OLD-weights");
    expect((await state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.9.0");
    // No backup or staging leftovers survive a completed rollback.
    await expect(stat(path.join(runtimeDir, ".backup-0.9.0"))).rejects.toThrow();
    await rm(root, { recursive: true, force: true });
  });

  it("a probe that throws is treated the same as a failed probe", async () => {
    await seedPriorInstall(paths, state, "0.9.0", OLD);
    const { mod } = buildModule({ paths, state, coordinator, diagnose: async () => ({ state: "ready" }), entries: [nativeEntry(), modelEntry("0.9.0", OLD)], probeModel: async () => { throw new Error("provider lost"); } });
    const offer = await mod.prepareInstallSet([NATIVE_ID, MODEL_ID]);
    const result = await mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(result.failedRuntimeId).toBe(MODEL_ID);
    expect(await readFile(path.join(paths.getRuntimePaths(MODEL_ID, "0.9.0").versionRoot, "weights.bin"), "utf8")).toBe("OLD-weights");
    await rm(root, { recursive: true, force: true });
  });

  it("D05: the probe receives the validated candidate manifest while disk still holds the producer shape", async () => {
    await seedPriorInstall(paths, state, "0.9.0", OLD);
    const seen: unknown[] = [];
    const { mod } = buildModule({
      paths, state, coordinator, diagnose: async () => ({ state: "ready" }),
      entries: [nativeEntry(), modelEntry("0.9.0", OLD)],
      probeModel: async (input) => {
        // The installed-record reader finds nothing here (producer shape on disk).
        seen.push({ manifest: input.manifest, disk: await state.readModelManifest(MODEL_ID, "0.9.0")?.catch(() => "unreadable") });
        return true;
      },
    });
    const offer = await mod.prepareInstallSet([NATIVE_ID, MODEL_ID]);
    const result = await mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(result.failedRuntimeId).toBeUndefined();
    expect((seen[0] as { manifest: { groundingAdapterId: string } }).manifest.groundingAdapterId).toBe("gui-actor-onnx");
    // The probe ran before the converted record was committed; the commit followed.
    expect((await state.readModelManifest(MODEL_ID, "0.9.0"))?.groundingAdapterId).toBe("gui-actor-onnx");
    await rm(root, { recursive: true, force: true });
  });

  it("without a probe, every file of the set must exist before activation", async () => {
    await seedPriorInstall(paths, state, "0.9.0", OLD);
    const { mod } = buildModule({ paths, state, coordinator, diagnose: async () => ({ state: "ready" }), entries: [nativeEntry(), modelEntry("0.9.0", OLD)] });
    const offer = await mod.prepareInstallSet([NATIVE_ID, MODEL_ID]);
    const result = await mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(result.failedRuntimeId).toBeUndefined();
    const { versionRoot } = paths.getRuntimePaths(MODEL_ID, "0.9.0");
    expect(await readFile(path.join(versionRoot, "weights.bin"), "utf8")).toBe("NEW-weights");
    await expect(stat(path.join(paths.getRuntimePaths(MODEL_ID, "0.9.0").runtimeDir, ".backup-0.9.0"))).rejects.toThrow();
    await rm(root, { recursive: true, force: true });
  });

  it("a deferred activation records durable intent, and a failed one clears it and keeps the old version", async () => {
    await seedPriorInstall(paths, state, "0.9.0", OLD);
    coordinator.acquireVersionLease(MODEL_ID, "0.9.0");
    const { mod } = buildModule({ paths, state, coordinator, diagnose: async () => ({ state: "ready" }), entries: [nativeEntry(), modelEntry("0.10.0", Buffer.from("NEW-weights"))], probeModel: async () => false });
    const offer = await mod.prepareInstallSet([NATIVE_ID, MODEL_ID]);
    const result = await mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(result.installed.find((i) => i.runtimeId === MODEL_ID)?.activated).toBe(false);
    const pending = await state.readPendingActivation(MODEL_ID);
    expect(pending).toMatchObject({ runtimeVersion: "0.10.0", packageSha256: modelEntry("0.10.0", Buffer.from("NEW-weights")).manifestSha256 });
    const { runtimeDir } = paths.getRuntimePaths(MODEL_ID, "0.10.0");
    await stat(path.join(runtimeDir, ".pending-0.10.0"));
    // The lease drops: the deferred swap runs, the probe fails, the previous version stays.
    coordinator.releaseVersionLease(MODEL_ID, "0.9.0");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await readFile(path.join(paths.getRuntimePaths(MODEL_ID, "0.9.0").versionRoot, "weights.bin"), "utf8")).toBe("OLD-weights");
    expect((await state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.9.0");
    expect(await state.readPendingActivation(MODEL_ID)).toBeNull();
    await rm(root, { recursive: true, force: true });
  });

  it("reconcile completes an interrupted deferred swap and clears stale records", async () => {
    // Stale record: no pending bytes.
    await state.writePendingActivation(MODEL_ID, { schemaVersion: 1, runtimeVersion: "0.11.0", packageSha256: "c".repeat(64), operationId: "op", deferredAt: new Date().toISOString() });
    const { mod } = buildModule({ paths, state, coordinator, diagnose: async () => ({ state: "ready" }), entries: [nativeEntry()] });
    await mod.reconcilePendingActivations();
    expect(await state.readPendingActivation(MODEL_ID)).toBeNull();

    // Interrupted swap: pending bytes on disk, no lease, active pointer elsewhere.
    const weights = Buffer.from("PENDING-weights");
    const entry = modelEntry("0.12.0", weights);
    const { runtimeDir, versionRoot } = paths.getRuntimePaths(MODEL_ID, "0.12.0");
    await mkdir(path.join(runtimeDir, ".pending-0.12.0"), { recursive: true });
    await writeFile(path.join(runtimeDir, ".pending-0.12.0", "manifest.json"), producerManifest("0.12.0", weights));
    await writeFile(path.join(runtimeDir, ".pending-0.12.0", "weights.bin"), weights);
    await state.writePendingActivation(MODEL_ID, { schemaVersion: 1, runtimeVersion: "0.12.0", packageSha256: entry.manifestSha256, operationId: "op", deferredAt: new Date().toISOString() });
    await mod.reconcilePendingActivations();
    expect(await readFile(path.join(versionRoot, "weights.bin"), "utf8")).toBe("PENDING-weights");
    expect((await state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.12.0");
    expect(await state.readPendingActivation(MODEL_ID)).toBeNull();
    await rm(root, { recursive: true, force: true });
  });
});
