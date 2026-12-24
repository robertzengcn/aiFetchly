// Audit B06 (CU-INST-02/06/15/18, CU-VISION-13; design §§5.9, 7.3–7.4): a
// catalog's uniqueness identity is runtime × kind × target × version, so a
// Windows x64 and a Mac arm64 build of one runtime coexist, several versions
// of one runtime coexist, and only a true duplicate is rejected. Model
// selection validates the COMPLETE tuple against the runtime that actually
// resolves for this target and ABI — never the first sufficiently new entry,
// whose target, ABI and providers may differ — plus the registered adapter's
// version, contract, architecture and processing revisions.
import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { parseLocalAiRuntimeCatalogV2 } from "@/schemas/localAiRuntime";
import {
  selectCompatibleModelV2,
  isModelEntryCompatible,
  compatibleRuntimeForModel,
} from "@/service/localAiRuntime/LocalAiRuntimeModelSelection";
import type { LocalAiRuntimeCatalogV2, LocalAiRuntimeTarget, ModelCatalogEntryV2 } from "@/entityTypes/localAiRuntimeTypes";

const sha256 = (data: string) : string => createHash("sha256").update(data).digest("hex");

const MANIFEST_BODY = JSON.stringify({ schemaVersion: 1, files: [] });

function nativeEntry(overrides: Record<string, unknown> = {}): { packageKind: string; runtimeId: string; runtimeVersion: string; platform: string; arch: string; downloadUrl: string; archiveFileName: string; archiveSizeBytes: number; installedSizeBytes: number; sha256: string; electronVersion: string; nodeModuleAbi: string; minAppVersion: string; entryModule: string; executionProviders: string[]; requiredFiles: string[]; dependencies: Record<string, string>; } {
  const platform = (overrides.platform as string) ?? "win32";
  const arch = (overrides.arch as string) ?? "x64";
  const version = (overrides.runtimeVersion as string) ?? "1.2.0";
  const name = `grounding-runtime-${platform}-${arch}-${version}.zip`;
  return {
    packageKind: "native_runtime",
    runtimeId: "grounding-onnxruntime",
    runtimeVersion: version,
    platform,
    arch,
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
    ...overrides,
  };
}

function modelEntry(overrides: Record<string, unknown> = {}): ModelCatalogEntryV2 {
  const files = [{ path: "manifest.json", url: "https://m.example/manifest.json", sizeBytes: MANIFEST_BODY.length, sha256: sha256(MANIFEST_BODY) }];
  return {
    packageKind: "model",
    runtimeId: "grounding-model-gui-actor-2b-int4",
    runtimeVersion: "0.9.0",
    platform: "any",
    arch: "any",
    minAppVersion: "1.0.0",
    downloadSizeBytes: files[0].sizeBytes,
    installedSizeBytes: files[0].sizeBytes + 1024,
    minSystemMemoryBytes: 8 * 1024 * 1024 * 1024,
    groundingContractVersion: 1,
    groundingAdapterId: "gui-actor-onnx",
    groundingAdapterVersion: "1.0.0",
    modelArchitecture: "gui-actor-2b-qwen2vl",
    modelManifestVersion: 1,
    preprocessingRevision: "qwen2vl-smartresize-v1",
    decodingRevision: "gui-actor-pointer-centroid-v1",
    calibrationRevision: "c1",
    requiresRuntime: { runtimeId: "grounding-onnxruntime", minVersion: "1.0.0" },
    supportedExecutionProviders: ["cpu"],
    license: { model: "MIT", baseModel: "Apache-2.0", baseModelId: "Qwen/Qwen2-VL-2B-Instruct" },
    manifestSha256: sha256(MANIFEST_BODY),
    files,
    ...overrides,
  } as unknown as ModelCatalogEntryV2;
}

function v2Doc(runtimes: unknown[]): { schemaVersion: number; catalogVersion: string; releaseTag: string; publishedAt: string; runtimes: unknown[]; } {
  return { schemaVersion: 2, catalogVersion: "1.0.0", releaseTag: "r1", publishedAt: "2026-10-12T00:00:00Z", runtimes };
}

const MODEL_ID = "grounding-model-gui-actor-2b-int4";
const DARWIN: LocalAiRuntimeTarget = { platform: "darwin", arch: "arm64", electronVersion: "43.5.1", nodeModuleAbi: "140", appVersion: "1.1.0" };
const WINDOWS: LocalAiRuntimeTarget = { platform: "win32", arch: "x64", electronVersion: "43.5.1", nodeModuleAbi: "140", appVersion: "1.1.0" };

describe("B06: catalog v2 entry identity", () => {
  it("the reproduced defect: Windows x64 and Mac arm64 builds of one runtime coexist", () => {
    const { catalog } = parseLocalAiRuntimeCatalogV2(v2Doc([nativeEntry(), nativeEntry({ platform: "darwin", arch: "arm64" })]));
    expect(catalog.runtimes.map((r) => `${r.platform}/${r.arch}`)).toEqual(["win32/x64", "darwin/arm64"]);
  });

  it("several versions of one runtime for the same target coexist", () => {
    const { catalog } = parseLocalAiRuntimeCatalogV2(v2Doc([nativeEntry(), nativeEntry({ runtimeVersion: "1.3.0" })]));
    expect(catalog.runtimes.map((r) => r.runtimeVersion)).toEqual(["1.2.0", "1.3.0"]);
  });

  it("a true duplicate (same kind, target and version) is rejected", () => {
    expect(() => parseLocalAiRuntimeCatalogV2(v2Doc([nativeEntry(), nativeEntry()]))).toThrow(/Duplicate/i);
  });

  it("several model versions coexist; the same model version twice is a duplicate", () => {
    expect(() => parseLocalAiRuntimeCatalogV2(v2Doc([modelEntry(), modelEntry({ runtimeVersion: "0.10.0" })]))).not.toThrow();
    expect(() => parseLocalAiRuntimeCatalogV2(v2Doc([modelEntry(), modelEntry()]))).toThrow(/Duplicate/i);
  });
});

describe("B06: model selection validates the complete tuple", () => {
  const mixed = () : LocalAiRuntimeCatalogV2 =>
    parseLocalAiRuntimeCatalogV2(
      v2Doc([
        // The Windows build offers cpu; the Mac build is DirectML-only.
        nativeEntry(),
        nativeEntry({ platform: "darwin", arch: "arm64", executionProviders: ["dml"] }),
      ])
    ).catalog;

  it("the reproduced defect: providers are checked against the runtime of THIS target, not the first entry", () => {
    // cpu-only model on darwin-arm64: the darwin runtime has no cpu provider.
    expect(isModelEntryCompatible(mixed(), modelEntry(), DARWIN)).toBe(false);
    // The same catalog on win32-x64 resolves fine.
    expect(isModelEntryCompatible(mixed(), modelEntry(), WINDOWS)).toBe(true);
  });

  it("the runtime must match platform, arch AND ABI", () => {
    const catalog = parseLocalAiRuntimeCatalogV2(v2Doc([nativeEntry({ nodeModuleAbi: "139" })])).catalog;
    expect(compatibleRuntimeForModel(catalog, modelEntry(), WINDOWS)).toBeNull();
    expect(compatibleRuntimeForModel(mixed(), modelEntry(), WINDOWS)).toMatchObject({ platform: "win32", arch: "x64", runtimeVersion: "1.2.0" });
  });

  it("picks the highest satisfying runtime version for the target", () => {
    const catalog = parseLocalAiRuntimeCatalogV2(v2Doc([nativeEntry(), nativeEntry({ runtimeVersion: "1.3.0" })])).catalog;
    expect(compatibleRuntimeForModel(catalog, modelEntry(), WINDOWS)?.runtimeVersion).toBe("1.3.0");
    expect(
      compatibleRuntimeForModel(catalog, modelEntry({ requiresRuntime: { runtimeId: "grounding-onnxruntime", minVersion: "1.4.0" } }), WINDOWS)
    ).toBeNull();
  });

  it.each([
    ["adapter version newer than the registered one", { groundingAdapterVersion: "1.1.0" }],
    ["a different adapter major", { groundingAdapterVersion: "2.0.0" }],
    ["an unknown adapter", { groundingAdapterId: "unknown-adapter" }],
    ["contract version mismatch", { groundingContractVersion: 2 }],
    ["architecture mismatch", { modelArchitecture: "gui-actor-3b-qwen2vl" }],
    ["preprocessing revision mismatch", { preprocessingRevision: "qwen2vl-smartresize-v2" }],
    ["decoding revision mismatch", { decodingRevision: "other-decoder" }],
    ["an app version above the entry's window", { minAppVersion: "9.0.0" }],
  ])("rejects %s", (_label, overrides) => {
    expect(isModelEntryCompatible(mixed(), modelEntry(overrides), WINDOWS)).toBe(false);
  });

  it("selects the newest compatible model version for the id, or fails explicitly", () => {
    const catalog = parseLocalAiRuntimeCatalogV2(
      v2Doc([
        nativeEntry(),
        nativeEntry({ platform: "darwin", arch: "arm64", executionProviders: ["dml"] }),
        modelEntry({ runtimeVersion: "0.8.0" }),
        modelEntry({ runtimeVersion: "0.9.0" }),
        modelEntry({ runtimeVersion: "1.0.0", preprocessingRevision: "unimplemented" }), // newest but incompatible
      ])
    ).catalog;
    expect(selectCompatibleModelV2(catalog, MODEL_ID, WINDOWS).runtimeVersion).toBe("0.9.0");
    expect(() => selectCompatibleModelV2(catalog, MODEL_ID, DARWIN)).toThrow(/compatible/i);
    // A prior app below the entry's minimum window never selects it.
    expect(() => selectCompatibleModelV2(catalog, MODEL_ID, { ...WINDOWS, appVersion: "0.9.0" })).toThrow(/compatible/i);
  });
});
