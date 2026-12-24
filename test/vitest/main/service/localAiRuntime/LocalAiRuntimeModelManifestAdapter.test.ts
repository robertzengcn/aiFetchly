// Audit B05 (CU-INST-06/12–16, CU-VISION-12–15; design §§3.1, 5.3, 5.9,
// 7.3–7.8): the host must intake the plugin producer's canonical grounding-model
// manifest (version / upstream / identity / graphs / licences / files.bytes)
// through a validated conversion, never reject it for not looking like the
// host's native record — and never again cast a model record into the native
// package-manifest type, which made the state reader and resolver blind to it.
import { describe, it, expect, beforeEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  parseInstalledGroundingModelManifest,
  convertProducerModelManifest,
  installedGroundingModelManifestSchema,
  producerModelManifestSchemaV1,
} from "@/service/localAiRuntime/LocalAiRuntimeModelManifestAdapter";
import { LocalAiRuntimePathService } from "@/service/localAiRuntime/LocalAiRuntimePathService";
import { LocalAiRuntimeStateStore } from "@/service/localAiRuntime/LocalAiRuntimeStateStore";
import { LocalAiRuntimeResolver } from "@/service/localAiRuntime/LocalAiRuntimeResolver";
import { GUI_ACTOR_PREPROCESSING_REVISION } from "@/childprocess/computer-use/GuiActorPreprocessor";
import { GUI_ACTOR_DECODING_REVISION } from "@/childprocess/computer-use/GuiActorPostprocessor";
import { capabilitiesOf } from "@/childprocess/computer-use/grounding/GroundingAdapterRegistry";
import type { LocalAiRuntimeTarget } from "@/entityTypes/localAiRuntimeTypes";

const TARGET: LocalAiRuntimeTarget = { platform: "win32", arch: "x64", electronVersion: "43.5.1", nodeModuleAbi: "140", appVersion: "1.0.0" };

/** The plugin producer's canonical FP16 manifest shape (contracts/fixtures/models/valid). */
function producerManifest(overrides: Record<string, unknown> = {}): { packageKind: string; runtimeId: string; version: string; upstream: { modelId: string; revision: string; licence: string; baseModel: { modelId: string; licence: string; }; }; identity: { groundingContractVersion: number; adapterId: string; architecture: string; manifestVersion: number; preprocessingRevision: string; decodingRevision: string; calibrationRevision: string; }; export: { pipelineVersion: string; exporter: string; opset: number; quantization: string; }; graphs: { name: string; inputs: string[]; outputs: string[]; }[]; executionProviders: string[]; files: { path: string; bytes: number; sha256: string; }[]; licences: { component: string; licence: string; noticePath: string; }[]; healthFixture: { imagePath: string; expectedPath: string; }; } {
  return {
    packageKind: "grounding-model",
    runtimeId: "grounding-model-gui-actor-2b-fp16",
    version: "0.1.0",
    upstream: {
      modelId: "microsoft/GUI-Actor-2B-Qwen2-VL",
      revision: "pending-phase0-pin",
      licence: "mit",
      baseModel: { modelId: "Qwen/Qwen2-VL-2B-Instruct", licence: "apache-2.0" },
    },
    identity: {
      groundingContractVersion: 1,
      adapterId: "gui-actor-onnx",
      architecture: "gui-actor-2b-qwen2vl",
      manifestVersion: 1,
      // The revisions this host build actually implements.
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: GUI_ACTOR_DECODING_REVISION,
      calibrationRevision: "cal-v1",
    },
    export: { pipelineVersion: "export-v1", exporter: "torch-onnx 2.6", opset: 17, quantization: "fp16" },
    graphs: [
      { name: "vision_encoder.onnx", inputs: ["pixel_values", "image_grid_thw"], outputs: ["image_embeds"] },
      { name: "pointer_head.onnx", inputs: ["image_pad_hidden", "pointer_pad_hidden"], outputs: ["attention_scores"] },
    ],
    executionProviders: ["dml", "cpu"],
    files: [
      { path: "vision_encoder.onnx", bytes: 1024, sha256: "1".repeat(64) },
      { path: "pointer_head.onnx", bytes: 512, sha256: "4".repeat(64) },
      { path: "health/fixture.png", bytes: 256, sha256: "6".repeat(64) },
    ],
    licences: [
      { component: "GUI-Actor weights", licence: "mit", noticePath: "LICENSES/GUI-ACTOR" },
      { component: "Qwen2-VL-2B base", licence: "apache-2.0", noticePath: "LICENSES/QWEN2-VL" },
    ],
    healthFixture: { imagePath: "health/fixture.png", expectedPath: "health/expected.json" },
    ...overrides,
  };
}

describe("B05: producer manifest conversion", () => {
  it("converts the canonical producer manifest into the host's installed record", () => {
    const converted = convertProducerModelManifest(producerManifest());
    expect(converted).toMatchObject({
      schemaVersion: 1,
      runtimeId: "grounding-model-gui-actor-2b-fp16",
      runtimeVersion: "0.1.0",
      modelManifestVersion: 1,
      groundingContractVersion: 1,
      groundingAdapterId: "gui-actor-onnx",
      groundingAdapterVersion: capabilitiesOf("gui-actor-onnx")?.version,
      modelArchitecture: "gui-actor-2b-qwen2vl",
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: GUI_ACTOR_DECODING_REVISION,
      calibrationRevision: "cal-v1",
      license: { model: "mit", baseModel: "apache-2.0", baseModelId: "Qwen/Qwen2-VL-2B-Instruct" },
      graphInputs: { image: "pixel_values" },
      pointerOutput: "attention_scores",
    });
    expect(converted.files).toEqual([
      { path: "vision_encoder.onnx", sizeBytes: 1024, sha256: "1".repeat(64) },
      { path: "pointer_head.onnx", sizeBytes: 512, sha256: "4".repeat(64) },
      { path: "health/fixture.png", sizeBytes: 256, sha256: "6".repeat(64) },
    ]);
    expect(converted.licences).toHaveLength(2);
    // The converted record is valid for the host's installed-manifest schema.
    expect(installedGroundingModelManifestSchema.safeParse(converted).success).toBe(true);
  });

  it("an explicit producer adapter version must be one this build can run", () => {
    expect(() =>
      convertProducerModelManifest(producerManifest({ identity: { ...producerManifest().identity, adapterVersion: "1.1.0" } }))
    ).toThrow(/adapter/i);
    expect(
      convertProducerModelManifest(producerManifest({ identity: { ...producerManifest().identity, adapterVersion: "1.0.0" } }))
        .groundingAdapterVersion
    ).toBe("1.0.0");
  });

  it.each([
    ["an unregistered adapter", { identity: { ...producerManifest().identity, adapterId: "unknown-adapter" } }, /adapter/i],
    ["a contract version this build does not implement", { identity: { ...producerManifest().identity, groundingContractVersion: 2 } }, /contract/i],
    ["processing revisions this build does not implement", { identity: { ...producerManifest().identity, preprocessingRevision: "prep-v1" } }, /revision/i],
    ["an architecture the adapter does not declare", { identity: { ...producerManifest().identity, architecture: "gui-actor-3b-qwen2vl" } }, /architecture/i],
    ["a traversal file path", { files: [{ path: "../escape.onnx", bytes: 1, sha256: "1".repeat(64) }] }, /path/i],
    ["a malformed sha256", { files: [{ path: "a.onnx", bytes: 1, sha256: "abc" }] }, /sha256/i],
    ["duplicate file paths", { files: [{ path: "a.onnx", bytes: 1, sha256: "1".repeat(64) }, { path: "a.onnx", bytes: 1, sha256: "1".repeat(64) }] }, /duplicate/i],
    ["no graphs", { graphs: [] }, /graph/i],
    ["a graph with no inputs", { graphs: [{ name: "g.onnx", inputs: [], outputs: ["y"] }] }, /input/i],
    ["no licences", { licences: [] }, /licen/i],
    ["a missing base model", { upstream: { modelId: "x", revision: "r", licence: "mit" } }, /baseModel/i],
    ["the wrong package kind", { packageKind: "native_runtime" }, /packageKind|grounding-model/i],
  ])("rejects %s", (_label, overrides, fragment) => {
    expect(() => convertProducerModelManifest({ ...producerManifest(), ...overrides } as Record<string, unknown>)).toThrow(fragment);
  });

  it("still accepts the host's own manifest shape (backward compatibility)", () => {
    const native = {
      schemaVersion: 1,
      modelArchitecture: "gui-actor-2b-qwen2vl",
      runtimeId: "grounding-model-gui-actor-2b-fp16",
      runtimeVersion: "0.1.0",
      modelManifestVersion: 1,
      groundingContractVersion: 1,
      groundingAdapterId: "gui-actor-onnx",
      groundingAdapterVersion: "1.0.0",
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: GUI_ACTOR_DECODING_REVISION,
      calibrationRevision: "cal-v1",
      files: [{ path: "a.onnx", url: "https://m.example/a.onnx", sizeBytes: 1, sha256: "1".repeat(64) }],
      license: { model: "MIT", baseModel: "Apache-2.0", baseModelId: "Qwen/Qwen2-VL-2B-Instruct" },
    };
    const parsed = parseInstalledGroundingModelManifest(native);
    expect(parsed.runtimeId).toBe("grounding-model-gui-actor-2b-fp16");
    expect(parsed.files[0].url).toBe("https://m.example/a.onnx");
  });

  it("fails with a typed error naming both shapes when neither parses", () => {
    expect(() => parseInstalledGroundingModelManifest({ hello: "world" })).toThrow(/producer|host/i);
  });

  it("the producer schema is pinned and versioned", () => {
    expect(producerModelManifestSchemaV1 instanceof z.ZodObject).toBe(true);
  });
});

describe("B05: model records are stored and resolved with their own schema", () => {
  let root: string;
  let paths: LocalAiRuntimePathService;
  let state: LocalAiRuntimeStateStore;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "cu-model-manifest-"));
    paths = new LocalAiRuntimePathService(root);
    state = new LocalAiRuntimeStateStore(paths);
  });

  it("writes and reads a model manifest; the native reader never sees it", async () => {
    const manifest = convertProducerModelManifest(producerManifest());
    await state.writeModelManifest("grounding-model-gui-actor-2b-fp16", "0.1.0", manifest);
    expect(await state.readModelManifest("grounding-model-gui-actor-2b-fp16", "0.1.0")).toEqual(manifest);
    expect(await state.readPackageManifest("grounding-model-gui-actor-2b-fp16", "0.1.0")).toBeNull();
    await rm(root, { recursive: true, force: true });
  });

  it("the resolver diagnoses a model id from its model manifest and files, not platform/ABI", async () => {
    const manifest = convertProducerModelManifest(producerManifest());
    const id = "grounding-model-gui-actor-2b-fp16" as const;
    await state.writeModelManifest(id, "0.1.0", manifest);
    const { versionRoot } = paths.getRuntimePaths(id, "0.1.0");
    for (const file of manifest.files) {
      await mkdir(path.dirname(path.join(versionRoot, file.path)), { recursive: true });
      // Audit R07 made diagnosis measure recorded sizes, so the placeholder
      // bytes match each file's manifest size (a short file is corruption).
      await writeFile(path.join(versionRoot, file.path), Buffer.alloc(file.sizeBytes, 0x78));
    }
    await state.writeActive({
      schemaVersion: 1,
      runtimeId: id,
      runtimeVersion: "0.1.0",
      activatedAt: new Date().toISOString(),
      packageSha256: "0".repeat(64),
    });
    const resolver = new LocalAiRuntimeResolver(paths, state, TARGET);
    const diagnosis = await resolver.diagnose(id);
    expect(diagnosis.state).toBe("ready");
    expect(diagnosis.modelManifest?.runtimeId).toBe(id);
    const resolved = await resolver.resolve(id);
    expect(resolved?.modelManifest?.files.map((f) => f.path)).toEqual(manifest.files.map((f) => f.path));
    expect(resolved?.manifest).toBeUndefined();

    // A missing model file is corruption.
    await rm(path.join(versionRoot, "pointer_head.onnx"));
    expect((await resolver.diagnose(id)).state).toBe("corrupted");
    await rm(root, { recursive: true, force: true });
  });
});
