// test/vitest/main/service/localAiRuntime/LocalAiRuntimeR07ComponentOps.test.ts
//
// Audit R07 (CU-INST-06–09/12–18, CU-VISION-13–14; design §§7.7–7.9):
// - A vision lease validates the ACTIVE model + runtime pair (required runtime
//   version and a shared execution provider), and the model activation probe
//   runs while holding the runtime's version lease.
// - Model resolution measures file sizes: a truncated file is never "ready".
// - Status, ordinary prepare/install, update check and repair of grounding ids
//   consult the v2 catalog instead of the v1 one.
// - Deferred commits and restart reconciliation run under the per-runtime
//   operation lock; removal clears pending callbacks, records and staged or
//   older versions so a deferred activation can never reappear.
// - Activation keeps durable commit phases: a swap that died between rename
//   and pointer commit is completed (or rolled back) and staged bytes are
//   re-verified before they are trusted.
// - An install set never proceeds to a model on a deferred native dependency
//   and reports per-entry failure with partial progress instead of throwing.
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";
import { LocalAiRuntimeModule } from "@/modules/LocalAiRuntimeModule";
import { LocalAiRuntimePathService } from "@/service/localAiRuntime/LocalAiRuntimePathService";
import { LocalAiRuntimeStateStore } from "@/service/localAiRuntime/LocalAiRuntimeStateStore";
import { LocalAiRuntimeCompatibilityService } from "@/service/localAiRuntime/LocalAiRuntimeCompatibilityService";
import { LocalAiRuntimeResolver } from "@/service/localAiRuntime/LocalAiRuntimeResolver";
import { LocalAiRuntimeOperationCoordinator } from "@/service/localAiRuntime/LocalAiRuntimeOperationCoordinator";
import { parseLocalAiRuntimeCatalogV2 } from "@/schemas/localAiRuntime";
import { validateVisionPair } from "@/service/localAiRuntime/LocalAiRuntimeVisionPair";
import { parseInstalledGroundingModelManifest } from "@/service/localAiRuntime/LocalAiRuntimeModelManifestAdapter";
import { GUI_ACTOR_PREPROCESSING_REVISION } from "@/childprocess/computer-use/GuiActorPreprocessor";
import { GUI_ACTOR_DECODING_REVISION } from "@/childprocess/computer-use/GuiActorPostprocessor";
import type { ModelCatalogEntryV2 } from "@/entityTypes/localAiRuntimeTypes";

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");
const NATIVE_ID = "grounding-onnxruntime" as const;
const MODEL_ID = "grounding-model-gui-actor-2b-int4" as const;
const GIB = 1024 * 1024 * 1024;
const TARGET = { platform: "win32" as const, arch: "x64" as const, electronVersion: "43.5.1", nodeModuleAbi: "140", appVersion: "1.1.0" };

function nativeManifest(version: string): string {
  return JSON.stringify({
    schemaVersion: 1,
    runtimeId: NATIVE_ID,
    runtimeVersion: version,
    platform: "win32",
    arch: "x64",
    electronVersion: "43.5.1",
    nodeModuleAbi: "140",
    entryModule: "onnxruntime-node",
    executionProviders: ["dml", "cpu"],
    requiredFiles: ["manifest.json"],
    dependencies: {},
    build: { commit: "abc", workflowRunId: "1", builtAt: "2026-10-12T00:00:00Z" },
  });
}

function nativeEntry(version = "1.2.0"): Record<string, unknown> {
  return {
    packageKind: "native_runtime",
    runtimeId: NATIVE_ID,
    runtimeVersion: version,
    platform: "win32",
    arch: "x64",
    downloadUrl: `https://releases.example/grounding-runtime-win32-x64-${version}.zip`,
    archiveFileName: `grounding-runtime-win32-x64-${version}.zip`,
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
      adapterVersion: "1.0.0",
      architecture: "gui-actor-2b-qwen2vl",
      manifestVersion: 1,
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: GUI_ACTOR_DECODING_REVISION,
      calibrationRevision: "gui-actor-calib-a0.850-t0.200",
    },
    graphs: [{ name: "pointer_head.onnx", inputs: ["image_pad_hidden"], outputs: ["attention_scores"] }],
    executionProviders: ["cpu"],
    files: [{ path: "weights.bin", bytes: weights.length, sha256: sha256(weights) }],
    licences: [{ component: "GUI-Actor weights", licence: "mit", noticePath: "LICENSES/GUI-ACTOR" }],
  });
}

function modelEntry(version: string, weights: Buffer, overrides: Record<string, unknown> = {}): ModelCatalogEntryV2 {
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
    calibrationRevision: "gui-actor-calib-a0.850-t0.200",
    requiresRuntime: { runtimeId: "grounding-onnxruntime", minVersion: "1.0.0" },
    supportedExecutionProviders: ["cpu"],
    license: { model: "MIT", baseModel: "Apache-2.0", baseModelId: "Qwen/Qwen2-VL-2B-Instruct" },
    manifestSha256: sha256(manifest),
    files,
    ...overrides,
  } as unknown as ModelCatalogEntryV2;
}

const NEW_WEIGHTS = Buffer.from("NEW-weights-0123456789");
const OLD_WEIGHTS = Buffer.from("OLD-weights-0123456789");

interface Env {
  root: string;
  paths: LocalAiRuntimePathService;
  state: LocalAiRuntimeStateStore;
  coordinator: LocalAiRuntimeOperationCoordinator;
  mod: LocalAiRuntimeModule;
  nativeDownloads: () => number;
  modelDownloads: () => number;
  probes: Array<Record<string, unknown>>;
  leasedDuringProbe: () => boolean[];
}

function buildEnv(options: {
  entries?: unknown[];
  modelVersion?: string;
  modelWeights?: Buffer;
  modelOverrides?: Record<string, unknown>;
  nativeVersion?: string;
  probe?: (input: Record<string, unknown>) => Promise<boolean>;
} = {}): Env {
  const root = fs.mkdtempSync(path.join(tmpdir(), "cu-r07-"));
  const paths = new LocalAiRuntimePathService(root);
  const state = new LocalAiRuntimeStateStore(paths);
  const coordinator = new LocalAiRuntimeOperationCoordinator();
  const resolver = new LocalAiRuntimeResolver(paths, state, TARGET);
  const entries = options.entries ?? [
    nativeEntry(options.nativeVersion ?? "1.2.0"),
    modelEntry(options.modelVersion ?? "0.9.0", options.modelWeights ?? NEW_WEIGHTS, options.modelOverrides),
  ];
  const catalog = parseLocalAiRuntimeCatalogV2({
    schemaVersion: 2, catalogVersion: "1.0.0", releaseTag: "r1", publishedAt: "2026-10-12T00:00:00Z", runtimes: entries,
  }).catalog;
  let nativeDownloads = 0;
  let modelDownloads = 0;
  const probes: Array<Record<string, unknown>> = [];
  const leasedDuringProbe: boolean[] = [];
  const mod = new LocalAiRuntimeModule({
    paths,
    state,
    catalog: { getCatalog: async () => { throw new Error("the v1 catalog must not be consulted for grounding ids"); } } as never,
    compatibility: new LocalAiRuntimeCompatibilityService(),
    download: {
      download: async (req: { destinationPath: string; entry: { runtimeVersion: string } }) => {
        nativeDownloads++;
        const zip = new AdmZip();
        zip.addFile("manifest.json", Buffer.from(nativeManifest(req.entry.runtimeVersion), "utf-8"));
        zip.addFile("package.json", Buffer.from("{}", "utf-8"));
        zip.writeZip(req.destinationPath);
        return { archivePath: req.destinationPath, downloadedBytes: 1024, sha256: "a".repeat(64) };
      },
    } as never,
    resolver,
    coordinator,
    health: { check: async () => ({ ok: true }) } as never,
    target: TARGET,
    publishProgress: (): void => undefined,
    getCatalogV2: async (): Promise<typeof catalog> => catalog,
    totalMemoryBytes: (): number => 16 * GIB,
    probeModel: async (input: Record<string, unknown>): Promise<boolean> => {
      probes.push(input);
      leasedDuringProbe.push(coordinator.isVersionLeased(NATIVE_ID, "1.2.0"));
      return options.probe ? options.probe(input) : true;
    },
    fileSetDownload: {
      download: async ({ entry, stagingRoot }: { entry: ModelCatalogEntryV2; stagingRoot: string }) => {
        modelDownloads++;
        const model = catalog.runtimes.find((e) => e.runtimeId === entry.runtimeId && e.packageKind === "model");
        const weights = model && model.packageKind === "model" && model.files[1]?.sizeBytes === OLD_WEIGHTS.length ? OLD_WEIGHTS : NEW_WEIGHTS;
        const manifest = producerManifest(entry.runtimeVersion, weights);
        fs.mkdirSync(stagingRoot, { recursive: true });
        fs.writeFileSync(path.join(stagingRoot, "manifest.json"), manifest);
        fs.writeFileSync(path.join(stagingRoot, "weights.bin"), weights);
        return {
          totalBytes: entry.downloadSizeBytes,
          files: entry.files.map((f) => ({ path: f.path, sha256: f.sha256, sizeBytes: f.sizeBytes })),
        };
      },
    } as never,
  });
  return {
    root, paths, state, coordinator, mod,
    nativeDownloads: () => nativeDownloads,
    modelDownloads: () => modelDownloads,
    probes,
    leasedDuringProbe: () => leasedDuringProbe,
  };
}

/** Seed an installed, resolvable native runtime (manifest + pointer). */
async function seedNative(env: Env, version = "1.2.0"): Promise<void> {
  const { versionRoot } = env.paths.getRuntimePaths(NATIVE_ID, version);
  fs.mkdirSync(versionRoot, { recursive: true });
  fs.writeFileSync(path.join(versionRoot, "manifest.json"), nativeManifest(version));
  fs.writeFileSync(path.join(versionRoot, "package.json"), "{}");
  await env.state.writePackageManifest(NATIVE_ID, version, JSON.parse(nativeManifest(version)));
  await env.state.writeActive({ schemaVersion: 1, runtimeId: NATIVE_ID, runtimeVersion: version, activatedAt: new Date().toISOString(), packageSha256: "a".repeat(64) });
}

/** Seed an installed, resolvable model version. */
async function seedModel(env: Env, version: string, weights: Buffer): Promise<void> {
  const { versionRoot } = env.paths.getRuntimePaths(MODEL_ID, version);
  fs.mkdirSync(versionRoot, { recursive: true });
  const manifest = producerManifest(version, weights);
  fs.writeFileSync(path.join(versionRoot, "manifest.json"), manifest);
  fs.writeFileSync(path.join(versionRoot, "weights.bin"), weights);
  await env.state.writeModelManifest(MODEL_ID, version, parseInstalledGroundingModelManifest(JSON.parse(manifest)));
  await env.state.writeActive({ schemaVersion: 1, runtimeId: MODEL_ID, runtimeVersion: version, activatedAt: new Date().toISOString(), packageSha256: sha256(manifest) });
}

async function installModel(env: Env, _weights: Buffer = NEW_WEIGHTS): Promise<void> {
  const offer = await env.mod.prepareInstallSet([NATIVE_ID, MODEL_ID]);
  const result = await env.mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
  expect(result.errorCode).toBeUndefined();
}

describe("R07: validateVisionPair — the active model + runtime pair", () => {
  it("refuses a runtime older than the model requires and a provider set with nothing in common", () => {
    const model = parseInstalledGroundingModelManifest(JSON.parse(producerManifest("0.9.0", NEW_WEIGHTS)));
    const catalogModel = modelEntry("0.9.0", NEW_WEIGHTS);
    expect(
      validateVisionPair({
        model,
        catalogModel,
        runtime: { runtimeVersion: "1.2.0", executionProviders: ["dml", "cpu"] },
      })
    ).toEqual({ ok: true });
    expect(
      validateVisionPair({
        model,
        catalogModel: modelEntry("0.9.0", NEW_WEIGHTS, { requiresRuntime: { runtimeId: "grounding-onnxruntime", minVersion: "1.3.0" } }),
        runtime: { runtimeVersion: "1.2.0", executionProviders: ["dml", "cpu"] },
      })
    ).toMatchObject({ ok: false, reason: expect.stringContaining("1.3.0") });
    expect(
      validateVisionPair({
        model,
        catalogModel: modelEntry("0.9.0", NEW_WEIGHTS, { supportedExecutionProviders: ["cuda"] }),
        runtime: { runtimeVersion: "1.2.0", executionProviders: ["dml", "cpu"] },
      })
    ).toMatchObject({ ok: false, reason: expect.stringMatching(/provider/i) });
    // A runtime that declares no provider still offers the CPU fallback.
    expect(
      validateVisionPair({ model, catalogModel, runtime: { runtimeVersion: "1.2.0", executionProviders: [] } })
    ).toEqual({ ok: true });
  });
});

describe("R07: the vision lease and the activation probe are bound to one healthy pair", () => {
  it("acquireVisionLease refuses an incompatible pair and leases nothing", async () => {
    const env = buildEnv({ modelOverrides: { requiresRuntime: { runtimeId: "grounding-onnxruntime", minVersion: "1.3.0" } } });
    await seedNative(env);
    await seedModel(env, "0.9.0", NEW_WEIGHTS);
    await expect(
      env.mod.acquireVisionLease({ sessionId: "cus_1", modelRuntimeId: MODEL_ID })
    ).resolves.toBeNull();
    expect(env.coordinator.isVersionLeased(MODEL_ID, "0.9.0")).toBe(false);
    expect(env.coordinator.isVersionLeased(NATIVE_ID, "1.2.0")).toBe(false);
  });

  it("the model probe runs while the runtime version is leased and receives the resolved runtime", async () => {
    const env = buildEnv();
    await seedNative(env);
    await installModel(env);
    expect(env.probes).toHaveLength(1);
    expect(env.probes[0].runtime).toMatchObject({ runtimeId: NATIVE_ID, runtimeVersion: "1.2.0" });
    expect(env.leasedDuringProbe()).toEqual([true]);
    // The probe's lease is released once the operation completes.
    expect(env.coordinator.isVersionLeased(NATIVE_ID, "1.2.0")).toBe(false);
    expect((await env.state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.9.0");
  });

  it("the probe fails closed when the model's runtime cannot be resolved", async () => {
    const env = buildEnv();
    // The pointer names a native version whose files are gone: not resolvable.
    await env.state.writeActive({ schemaVersion: 1, runtimeId: NATIVE_ID, runtimeVersion: "1.2.0", activatedAt: new Date().toISOString(), packageSha256: "a".repeat(64) });
    await env.state.writePackageManifest(NATIVE_ID, "1.2.0", JSON.parse(nativeManifest("1.2.0")));
    const offer = await env.mod.prepareInstallSet([MODEL_ID]);
    const result = await env.mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(result.errorCode).toBe("runtime_dependency_missing");
    expect(env.probes).toHaveLength(0);
    expect(await env.state.readActive(MODEL_ID)).toBeNull();
  });

  it("a truncated installed model file is corrupted, never ready", async () => {
    const env = buildEnv();
    await seedNative(env);
    await seedModel(env, "0.9.0", NEW_WEIGHTS);
    const { versionRoot } = env.paths.getRuntimePaths(MODEL_ID, "0.9.0");
    fs.writeFileSync(path.join(versionRoot, "weights.bin"), NEW_WEIGHTS.subarray(0, 4));
    expect(await env.mod.resolveForUse(MODEL_ID)).toBeNull();
    expect((await env.mod.getStatus(MODEL_ID)).state).toBe("corrupted");
  });
});

describe("R07: grounding ids use the v2 catalog for status, prepare, install, update and repair", () => {
  it("status, prepare and install of a model go through the v2 catalog and activate it", async () => {
    const env = buildEnv();
    await seedNative(env);
    const before = await env.mod.getStatus(MODEL_ID);
    expect(before).toMatchObject({ state: "download_required", availableVersion: "0.9.0" });
    expect(before.availableVersion).toBe("0.9.0");
    const nativeBefore = await env.mod.getStatus(NATIVE_ID);
    expect(nativeBefore).toMatchObject({ state: "ready", installedVersion: "1.2.0" });

    const offer = await env.mod.prepareInstall(MODEL_ID);
    expect(offer).toMatchObject({ runtimeId: MODEL_ID, runtimeVersion: "0.9.0" });
    const result = await env.mod.install({
      operationId: offer.operationId,
      runtimeId: MODEL_ID,
      expectedRuntimeVersion: offer.runtimeVersion,
      consentToken: offer.consentToken,
    });
    expect(result).toMatchObject({ activated: true, runtimeVersion: "0.9.0" });
    expect((await env.mod.getStatus(MODEL_ID)).state).toBe("ready");
  });

  it("update check and status report the newer v2 version; repair reinstalls through v2", async () => {
    const env = buildEnv({ modelVersion: "0.10.0" });
    await seedNative(env);
    await seedModel(env, "0.9.0", OLD_WEIGHTS);
    const update = await env.mod.checkForUpdate(MODEL_ID);
    expect(update).toMatchObject({ installedVersion: "0.9.0", availableVersion: "0.10.0" });
    expect((await env.mod.getStatus(MODEL_ID)).state).toBe("update_available");
    const repair = await env.mod.repair(MODEL_ID);
    expect(repair).toMatchObject({ runtimeId: MODEL_ID, runtimeVersion: "0.10.0", activated: true });
    expect((await env.state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.10.0");
  });
});

describe("R07: deferred commits and reconciliation run under the operation lock", () => {
  it("an in-process deferred commit waits for the operation lock and lands afterwards", async () => {
    const env = buildEnv({ modelVersion: "0.10.0" });
    await seedNative(env);
    await seedModel(env, "0.9.0", OLD_WEIGHTS);
    // The live version is leased: the update is prepared, not activated.
    env.coordinator.acquireVersionLease(MODEL_ID, "0.9.0");
    const offer = await env.mod.prepareInstallSet([MODEL_ID]);
    const deferred = await env.mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(deferred.installed[0]).toMatchObject({ runtimeId: MODEL_ID, activated: false });
    expect(await env.state.readPendingActivation(MODEL_ID)).not.toBeNull();

    // Another operation holds the runtime when the last lease drops: the
    // deferred commit must NOT bypass the lock; it stays pending.
    const foreign = env.coordinator.acquire(MODEL_ID, "foreign-op");
    env.coordinator.releaseVersionLease(MODEL_ID, "0.9.0");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect((await env.state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.9.0");
    expect(await env.state.readPendingActivation(MODEL_ID)).not.toBeNull();
    expect(env.coordinator.hasPendingActivation(MODEL_ID)).toBe(true);

    // Once the lock is free the durable intent is committed.
    env.coordinator.release(foreign.operationId);
    await env.mod.reconcilePendingActivations();
    expect((await env.state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.10.0");
    expect(await env.state.readPendingActivation(MODEL_ID)).toBeNull();
    expect(env.coordinator.hasPendingActivation(MODEL_ID)).toBe(false);
  });

  it("a pending record is not committed while the runtime is busy and is committed afterwards", async () => {
    const env = buildEnv({ modelVersion: "0.11.0" });
    await seedNative(env);
    await seedModel(env, "0.9.0", OLD_WEIGHTS);
    // Stage a pending activation exactly as a deferral leaves it.
    const staged = env.paths.getRuntimePaths(MODEL_ID, "0.11.0");
    const pendingRoot = path.join(staged.runtimeDir, ".pending-0.11.0");
    fs.mkdirSync(pendingRoot, { recursive: true });
    fs.writeFileSync(path.join(pendingRoot, "manifest.json"), producerManifest("0.11.0", NEW_WEIGHTS));
    fs.writeFileSync(path.join(pendingRoot, "weights.bin"), NEW_WEIGHTS);
    await env.state.writePendingActivation(MODEL_ID, {
      schemaVersion: 1, runtimeVersion: "0.11.0", packageSha256: sha256(producerManifest("0.11.0", NEW_WEIGHTS)),
      operationId: "op", deferredAt: new Date().toISOString(),
    });

    const foreign = env.coordinator.acquire(MODEL_ID, "foreign-op");
    await env.mod.reconcilePendingActivations();
    expect((await env.state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.9.0");
    expect(await env.state.readPendingActivation(MODEL_ID)).not.toBeNull();

    env.coordinator.release(foreign.operationId);
    await env.mod.reconcilePendingActivations();
    expect((await env.state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.11.0");
    expect(await env.state.readPendingActivation(MODEL_ID)).toBeNull();
    // The commit ran the activation probe under the runtime lease.
    expect(env.probes.length).toBeGreaterThanOrEqual(1);
  });
});

describe("R07: removal clears everything a deferred activation could bring back", () => {
  it("remove deletes the pending record, staged and backup bytes and older versions; nothing reappears", async () => {
    const env = buildEnv();
    await seedNative(env);
    await seedModel(env, "0.9.0", NEW_WEIGHTS);
    const active = env.paths.getRuntimePaths(MODEL_ID, "0.9.0");
    const pendingRoot = path.join(active.runtimeDir, ".pending-0.10.0");
    const backupRoot = path.join(active.runtimeDir, ".backup-0.8.0");
    const older = env.paths.getRuntimePaths(MODEL_ID, "0.8.0");
    for (const dir of [pendingRoot, backupRoot, older.versionRoot]) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "manifest.json"), "{}");
    }
    await env.state.writePendingActivation(MODEL_ID, {
      schemaVersion: 1, runtimeVersion: "0.10.0", packageSha256: "b".repeat(64), operationId: "op", deferredAt: new Date().toISOString(),
    });

    await env.mod.remove({ runtimeId: MODEL_ID, removeModels: false });
    expect(await env.state.readActive(MODEL_ID)).toBeNull();
    expect(await env.state.readPendingActivation(MODEL_ID)).toBeNull();
    expect(fs.existsSync(active.versionRoot)).toBe(false);
    expect(fs.existsSync(pendingRoot)).toBe(false);
    expect(fs.existsSync(backupRoot)).toBe(false);
    expect(fs.existsSync(older.versionRoot)).toBe(false);

    // Nothing can come back on a later reconciliation.
    await env.mod.reconcilePendingActivations();
    expect(await env.state.readActive(MODEL_ID)).toBeNull();
    expect(fs.existsSync(active.versionRoot)).toBe(false);
  });
});

describe("R07: durable commit phases survive a crash between rename and pointer commit", () => {
  it("a swap recorded as swapped is completed: manifest written and pointer flipped", async () => {
    const env = buildEnv({ modelVersion: "0.11.0" });
    await seedNative(env);
    await seedModel(env, "0.9.0", OLD_WEIGHTS);
    // New bytes already renamed into the version root; the pointer never flipped.
    const target = env.paths.getRuntimePaths(MODEL_ID, "0.11.0");
    fs.mkdirSync(target.versionRoot, { recursive: true });
    fs.writeFileSync(path.join(target.versionRoot, "manifest.json"), producerManifest("0.11.0", NEW_WEIGHTS));
    fs.writeFileSync(path.join(target.versionRoot, "weights.bin"), NEW_WEIGHTS);
    await env.state.writePendingActivation(MODEL_ID, {
      schemaVersion: 1, runtimeVersion: "0.11.0", packageSha256: sha256(producerManifest("0.11.0", NEW_WEIGHTS)),
      operationId: "op", deferredAt: new Date().toISOString(), phase: "swapped",
    });
    await env.mod.reconcilePendingActivations();
    expect((await env.state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.11.0");
    expect(await env.state.readModelManifest(MODEL_ID, "0.11.0")).not.toBeNull();
    expect(await env.state.readPendingActivation(MODEL_ID)).toBeNull();
  });

  it("a crash after the backup rename but before the swap is rolled back", async () => {
    const env = buildEnv();
    await seedNative(env);
    await seedModel(env, "0.9.0", OLD_WEIGHTS);
    const active = env.paths.getRuntimePaths(MODEL_ID, "0.9.0");
    // Old bytes were moved aside; the new ones never arrived.
    fs.renameSync(active.versionRoot, path.join(active.runtimeDir, ".backup-0.9.0"));
    expect(await env.mod.resolveForUse(MODEL_ID)).toBeNull();
    await env.mod.reconcilePendingActivations();
    expect(fs.existsSync(path.join(active.versionRoot, "weights.bin"))).toBe(true);
    expect((await env.mod.resolveForUse(MODEL_ID))?.runtimeVersion).toBe("0.9.0");
  });

  it("tampered staged bytes are never activated: the record and bytes are cleaned up, the old version stays", async () => {
    const env = buildEnv({ modelVersion: "0.11.0" });
    await seedNative(env);
    await seedModel(env, "0.9.0", OLD_WEIGHTS);
    const target = env.paths.getRuntimePaths(MODEL_ID, "0.11.0");
    const pendingRoot = path.join(target.runtimeDir, ".pending-0.11.0");
    fs.mkdirSync(pendingRoot, { recursive: true });
    fs.writeFileSync(path.join(pendingRoot, "manifest.json"), producerManifest("0.11.0", NEW_WEIGHTS));
    // Truncated / replaced after the deferral was verified.
    fs.writeFileSync(path.join(pendingRoot, "weights.bin"), "TAMPERED");
    await env.state.writePendingActivation(MODEL_ID, {
      schemaVersion: 1, runtimeVersion: "0.11.0", packageSha256: sha256(producerManifest("0.11.0", NEW_WEIGHTS)),
      operationId: "op", deferredAt: new Date().toISOString(),
    });
    await env.mod.reconcilePendingActivations();
    expect((await env.state.readActive(MODEL_ID))?.runtimeVersion).toBe("0.9.0");
    expect(await env.state.readPendingActivation(MODEL_ID)).toBeNull();
    expect(fs.existsSync(pendingRoot)).toBe(false);
    expect(fs.existsSync(target.versionRoot)).toBe(false);
    expect(env.probes).toHaveLength(0);
  });
});

describe("R07: install sets report per-entry failure with partial progress", () => {
  it("a model is never installed on a native dependency whose activation was deferred", async () => {
    const env = buildEnv({ nativeVersion: "1.2.0" });
    await seedNative(env, "1.1.0");
    // The live native version is leased → the 1.2.0 upgrade can only be prepared.
    env.coordinator.acquireVersionLease(NATIVE_ID, "1.1.0");
    const offer = await env.mod.prepareInstallSet([NATIVE_ID, MODEL_ID]);
    const result = await env.mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken });
    expect(result.installed).toEqual([{ runtimeId: NATIVE_ID, runtimeVersion: "1.2.0", activated: false }]);
    expect(result.failedRuntimeId).toBe(MODEL_ID);
    expect(result.errorCode).toBe("runtime_busy");
    expect(env.modelDownloads()).toBe(0);
    expect(env.probes).toHaveLength(0);
    expect(await env.state.readActive(MODEL_ID)).toBeNull();
    env.coordinator.releaseVersionLease(NATIVE_ID, "1.1.0");
  });

  it("a busy later entry returns typed partial progress instead of throwing", async () => {
    const env = buildEnv();
    await seedNative(env);
    const foreign = env.coordinator.acquire(MODEL_ID, "foreign-op");
    const offer = await env.mod.prepareInstallSet([NATIVE_ID, MODEL_ID]);
    let result: Awaited<ReturnType<Env["mod"]["installSet"]>> | null = null;
    await expect(
      env.mod.installSet({ operationId: offer.operationId, consentToken: offer.consentToken }).then((r) => {
        result = r;
      })
    ).resolves.toBeUndefined();
    env.coordinator.release(foreign.operationId);
    expect(result).not.toBeNull();
    expect(result!.installed).toEqual([{ runtimeId: NATIVE_ID, runtimeVersion: "1.2.0", activated: true }]);
    expect(result!.failedRuntimeId).toBe(MODEL_ID);
    expect(result!.errorCode).toBe("runtime_busy");
    expect(env.modelDownloads()).toBe(0);
  });
});
