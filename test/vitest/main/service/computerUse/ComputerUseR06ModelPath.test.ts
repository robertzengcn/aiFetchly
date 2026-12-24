// test/vitest/main/service/computerUse/ComputerUseR06ModelPath.test.ts
//
// Audit R06 (CU-INST-06/12/16, CU-VISION-02/07–16; design §§5.3, 5.6, 5.9, 7.7):
// - ONE manifest path: the worker accepts the SAME canonical producer
//   `manifest.json` the installer validated (identity under `identity`) and the
//   host's installed record, and binds the on-disk document to the validated
//   identity tuple handed over the load request (architecture, adapter,
//   processing + calibration revisions). A disagreement fails closed.
// - Calibration is derived from the manifest's qualified calibration revision,
//   never a fixed constant; an unknown revision never loads.
// - The health expectation follows the shared `health-expected-v1` contract
//   (versioned target text + expected normalized point); the probe validates
//   outcome/candidate count and geometry against it.
// - Worker result intake refuses `target_not_found` carrying candidates.
// - The native runtime probe initializes every declared execution provider on
//   the packaged CPU health graph instead of only checking an export symbol.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import path from "node:path";
import {
  parseGuiActorModelManifest,
  readGuiActorModelManifest,
} from "@/childprocess/computer-use/grounding/GuiActorManifestIntake";
import {
  GUI_ACTOR_DEFAULT_CALIBRATION,
  calibrationForRevision,
  calibrationRevisionOf,
} from "@/childprocess/computer-use/GuiActorPostprocessor";
import {
  GUI_ACTOR_PREPROCESSING_REVISION,
} from "@/childprocess/computer-use/GuiActorPreprocessor";
import { validateGroundResult } from "@/childprocess/computer-use/grounding/GroundingModelAdapter";
import { validateResultReply } from "@/childprocess/computer-use/grounding/GroundingReplyValidation";
import {
  GROUNDING_PROBE_BUDGET_MS,
  probeGroundingModel,
  readGroundingHealthFixture,
  type GroundingModelProbeInput,
} from "@/service/computerUse/ComputerUseGroundingProbe";
import type { GroundingWorkerProcess } from "@/service/computerUse/ComputerUseGroundingClient";
import {
  dispatchProbeMessage,
  type ProbeSink,
} from "@/childprocess/local-ai-runtime/RuntimeProbeWorker";
import type { RuntimeProbeResult } from "@/schemas/worker/runtimeProbe";

const CALIBRATION_REVISION = calibrationRevisionOf(GUI_ACTOR_DEFAULT_CALIBRATION);

interface ProducerIdentity {
  readonly groundingContractVersion: number;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly architecture: string;
  readonly manifestVersion: number;
  readonly preprocessingRevision: string;
  readonly decodingRevision: string;
  readonly calibrationRevision: string;
}

interface ProducerManifest {
  readonly packageKind: "grounding-model";
  readonly runtimeId: string;
  readonly version: string;
  readonly upstream: Record<string, unknown>;
  readonly identity: ProducerIdentity;
  readonly graphs: readonly { name: string; inputs: string[]; outputs: string[] }[];
  readonly executionProviders: string[];
  readonly files: { path: string; bytes: number; sha256: string }[];
  readonly licences: { component: string; licence: string; noticePath: string }[];
}

/** The plugin producer's canonical model document (contracts/fixtures/models/valid). */
function producerManifest(overrides: Partial<ProducerManifest> = {}): ProducerManifest {
  return {
    packageKind: "grounding-model",
    runtimeId: "grounding-model-gui-actor-2b-fp16",
    version: "0.1.0",
    upstream: {
      modelId: "microsoft/GUI-Actor-2B-Qwen2-VL",
      revision: "r1",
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
      decodingRevision: "gui-actor-pointer-centroid-v1",
      calibrationRevision: CALIBRATION_REVISION,
    },
    graphs: [
      { name: "vision_encoder.onnx", inputs: ["pixel_values", "image_grid_thw"], outputs: ["image_embeds"] },
      { name: "decoder_prefill.onnx", inputs: ["input_embeds", "position_ids"], outputs: ["image_pad_hidden", "pointer_pad_hidden"] },
      { name: "pointer_head.onnx", inputs: ["image_pad_hidden", "pointer_pad_hidden"], outputs: ["attention_scores"] },
    ],
    executionProviders: ["dml", "cpu"],
    files: [{ path: "manifest.json", bytes: 1, sha256: "a".repeat(64) }],
    licences: [{ component: "GUI-Actor weights", licence: "mit", noticePath: "LICENSES/GUI-ACTOR" }],
    ...overrides,
  };
}

/** The validated identity tuple the host hands the worker with the load request. */
const VALIDATED_IDENTITY = {
  groundingContractVersion: 1,
  groundingAdapterId: "gui-actor-onnx",
  groundingAdapterVersion: "1.0.0",
  modelArchitecture: "gui-actor-2b-qwen2vl",
  preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
  decodingRevision: "gui-actor-pointer-centroid-v1",
  calibrationRevision: CALIBRATION_REVISION,
};

describe("R06: one manifest path — worker intake of the canonical producer document", () => {
  let modelRoot: string;
  beforeEach(() => {
    modelRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cu-r06-model-"));
  });
  afterEach(() => {
    fs.rmSync(modelRoot, { recursive: true, force: true });
  });

  it("parses the producer's canonical document (identity under `identity`) with derived graph bindings", () => {
    const view = parseGuiActorModelManifest(producerManifest());
    expect(view).toMatchObject({
      modelArchitecture: "gui-actor-2b-qwen2vl",
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: "gui-actor-pointer-centroid-v1",
      calibrationRevision: CALIBRATION_REVISION,
      graphInputs: { image: "pixel_values" },
      pointerOutput: "attention_scores",
    });
  });

  it("still parses the host's installed record shape (flat identity fields)", () => {
    const view = parseGuiActorModelManifest({
      modelArchitecture: "gui-actor-2b-qwen2vl",
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: "gui-actor-pointer-centroid-v1",
      calibrationRevision: CALIBRATION_REVISION,
      graphInputs: { image: "pixel_values" },
      pointerOutput: "attention_scores",
    });
    expect(view.pointerOutput).toBe("attention_scores");
    expect(view.calibrationRevision).toBe(CALIBRATION_REVISION);
  });

  it("reads the producer manifest.json the installer left in the version root and binds it to the validated identity", () => {
    fs.writeFileSync(path.join(modelRoot, "manifest.json"), JSON.stringify(producerManifest()));
    const view = readGuiActorModelManifest(modelRoot, VALIDATED_IDENTITY);
    expect(view.modelArchitecture).toBe("gui-actor-2b-qwen2vl");
    expect(view.calibrationRevision).toBe(CALIBRATION_REVISION);
  });

  it("fails closed (model_not_ready) when the on-disk identity disagrees with the validated record", () => {
    fs.writeFileSync(
      path.join(modelRoot, "manifest.json"),
      JSON.stringify(
        producerManifest({
          identity: { ...producerManifest().identity, calibrationRevision: "gui-actor-calib-a0.900-t0.300" },
        })
      )
    );
    expect(() => readGuiActorModelManifest(modelRoot, VALIDATED_IDENTITY)).toThrow(/calibrationRevision|does not match/i);

    // A validated record that disagrees with the on-disk architecture fails too.
    fs.writeFileSync(path.join(modelRoot, "manifest.json"), JSON.stringify(producerManifest()));
    expect(() =>
      readGuiActorModelManifest(modelRoot, { ...VALIDATED_IDENTITY, modelArchitecture: "other-arch" })
    ).toThrow(/architecture/i);
  });

  it("fails closed on an unknown document shape, a missing file and an unimplemented processing revision", () => {
    fs.writeFileSync(path.join(modelRoot, "manifest.json"), JSON.stringify({ hello: "world" }));
    expect(() => readGuiActorModelManifest(modelRoot, VALIDATED_IDENTITY)).toThrow(/manifest/i);
    fs.rmSync(path.join(modelRoot, "manifest.json"));
    expect(() => readGuiActorModelManifest(modelRoot, VALIDATED_IDENTITY)).toThrow(/manifest/i);
    fs.writeFileSync(
      path.join(modelRoot, "manifest.json"),
      JSON.stringify(producerManifest({ identity: { ...producerManifest().identity, preprocessingRevision: "prep-v999" } }))
    );
    expect(() => readGuiActorModelManifest(modelRoot)).toThrow(/processing revisions/i);
  });
});

describe("R06: calibration comes from the qualified revision, not a constant", () => {
  it("resolves the registered calibration for a known revision and nothing for an unknown one", () => {
    expect(calibrationForRevision(CALIBRATION_REVISION)).toEqual(GUI_ACTOR_DEFAULT_CALIBRATION);
    expect(calibrationForRevision("cal-v1")).toBeNull();
    expect(calibrationForRevision("")).toBeNull();
  });
});

describe("R06: health-expected-v1 — shared expectation contract drives the fixture inference", () => {
  let modelRoot: string;
  beforeEach(async () => {
    modelRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cu-r06-probe-"));
    fs.mkdirSync(path.join(modelRoot, "health"), { recursive: true });
    fs.writeFileSync(path.join(modelRoot, "health", "fixture.png"), pngHeader(640, 480));
  });
  afterEach(() => {
    fs.rmSync(modelRoot, { recursive: true, force: true });
  });

  function writeExpected(expected: unknown): void {
    fs.writeFileSync(path.join(modelRoot, "health", "expected.json"), JSON.stringify(expected));
  }

  const SHARED_EXPECTED = {
    schemaVersion: 1,
    targetDescription: "the Save button",
    expectedPointNormalized: [0.5, 0.4],
    toleranceNormalized: 0.05,
    expectedRegionNormalized: { x: 0.4, y: 0.3, width: 0.2, height: 0.2 },
  };

  it("reads the shared contract: version, target text, expected point and optional region", async () => {
    writeExpected(SHARED_EXPECTED);
    expect(await readGroundingHealthFixture(modelRoot)).toMatchObject({
      imageWidth: 640,
      imageHeight: 480,
      targetDescription: "the Save button",
      expectedPointNormalized: { x: 0.5, y: 0.4 },
      toleranceNormalized: 0.05,
      expectedRegionNormalized: { x: 0.4, y: 0.3, width: 0.2, height: 0.2 },
    });
  });

  it("accepts the minimal point-only form with the default tolerance", async () => {
    writeExpected({ schemaVersion: 1, targetDescription: "the Save button", expectedPointNormalized: [0.5, 0.4] });
    expect(await readGroundingHealthFixture(modelRoot)).toMatchObject({
      expectedPointNormalized: { x: 0.5, y: 0.4 },
      toleranceNormalized: 0.05,
      expectedRegionNormalized: null,
    });
  });

  it("rejects a bare point array, a missing target, and out-of-unit geometry", async () => {
    writeExpected({ point: [0.5, 0.5] });
    await expect(readGroundingHealthFixture(modelRoot)).rejects.toThrow(/schemaVersion|targetDescription|expectedPoint/i);
    writeExpected({ schemaVersion: 1, expectedPointNormalized: [0.5, 0.4] });
    await expect(readGroundingHealthFixture(modelRoot)).rejects.toThrow(/targetDescription/i);
    writeExpected({ schemaVersion: 1, targetDescription: "x", expectedPointNormalized: [1.5, 0.4] });
    await expect(readGroundingHealthFixture(modelRoot)).rejects.toThrow(/expectedPoint/i);
  });

  it("the probe grounds the fixture with the manifest's calibration + identity and checks the point AND region", async () => {
    writeExpected(SHARED_EXPECTED);
    const loads: Record<string, unknown>[] = [];
    const { worker } = fakeWorker({ ground: "hit", onLoad: (payload) => loads.push(payload) });
    expect(await probeGroundingModel(() => worker, input(modelRoot), { replyTimeoutMs: 2_000 })).toBe(true);
    expect(loads[0]).toMatchObject({
      adapterId: "gui-actor-onnx",
      calibration: { ambiguityRatio: 0.85, absenceThreshold: 0.2 },
      modelIdentity: VALIDATED_IDENTITY,
    });
    // Inside the point tolerance but outside the declared region → not qualified.
    const { worker: outsideRegion } = fakeWorker({ ground: "outside-region" });
    expect(await probeGroundingModel(() => outsideRegion, input(modelRoot), { replyTimeoutMs: 2_000 })).toBe(false);
    // Inside the region but farther than the point tolerance → not qualified.
    const { worker: farPoint } = fakeWorker({ ground: "far-point" });
    expect(await probeGroundingModel(() => farPoint, input(modelRoot), { replyTimeoutMs: 2_000 })).toBe(false);
  });

  it("an unqualified calibration revision never loads the worker at all", async () => {
    writeExpected(SHARED_EXPECTED);
    const { worker, state } = fakeWorker({ ground: "hit" });
    const qualified = input(modelRoot);
    const unqualified: GroundingModelProbeInput = {
      ...qualified,
      manifest: { ...qualified.manifest, calibrationRevision: "cal-v1" },
    };
    expect(await probeGroundingModel(() => worker, unqualified, { replyTimeoutMs: 2_000 })).toBe(false);
    expect(state.loads).toBe(0);
  });
});

describe("R06: target_not_found is an absence without candidates at both boundaries", () => {
  const transform = { modelWidth: 640, modelHeight: 480, cropX: 0, cropY: 0, scaleX: 1, scaleY: 1, padX: 0, padY: 0 };
  const identity = {
    adapterId: "gui-actor-onnx", adapterVersion: "1.0.0", modelArchitecture: "gui-actor-2b-qwen2vl",
    runtimeId: "grounding-onnxruntime", runtimeVersion: "1.18.0", preprocessingRevision: "p",
    decodingRevision: "d", calibrationRevision: CALIBRATION_REVISION, executionProvider: "cpu",
  };

  it("host intake refuses a target_not_found result that still carries candidates", () => {
    const payload = {
      requestKey: "k", generation: 1, observationId: "o", outcome: "target_not_found",
      candidates: [{ nx: 0.5, ny: 0.5, score: 0.1 }], transform, identity,
      timings: { preprocessMs: 1, inferenceMs: 1, postprocessMs: 1 },
    };
    expect(() => validateResultReply(payload, { identity, provider: "cpu" })).toThrow(/target_not_found|candidates/i);
    expect(() =>
      validateResultReply({ ...payload, candidates: [] }, { identity, provider: "cpu" })
    ).not.toThrow();
  });

  it("worker-side result validation refuses the same inconsistency before it is sent", () => {
    expect(() =>
      validateGroundResult({
        candidates: [{ nx: 0.5, ny: 0.5, score: 0.1 }],
        transform,
        outcome: "target_not_found",
        timings: { preprocessMs: 1, inferenceMs: 1, postprocessMs: 1 },
      })
    ).toThrow(/target_not_found|candidates/i);
    expect(() =>
      validateGroundResult({ candidates: [], transform, outcome: "target_not_found", timings: { preprocessMs: 1, inferenceMs: 1, postprocessMs: 1 } })
    ).not.toThrow();
  });
});

describe("R06: native runtime probe initializes declared providers on the CPU health graph", () => {
  let runtimeRoot: string;
  beforeEach(() => {
    runtimeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cu-r06-ort-"));
    fs.writeFileSync(path.join(runtimeRoot, "package.json"), JSON.stringify({ name: "fake-ort-runtime" }));
    fs.mkdirSync(path.join(runtimeRoot, "health"), { recursive: true });
    fs.writeFileSync(path.join(runtimeRoot, "health", "add.onnx"), Buffer.from([0x08, 0x01, 0x12, 0x00]));
  });
  afterEach(() => {
    fs.rmSync(runtimeRoot, { recursive: true, force: true });
  });

  function writeFakeOrt(failingProvider: string | null): string {
    fs.writeFileSync(
      path.join(runtimeRoot, "fake-ort.js"),
      `class InferenceSession {
        static async create(model, options) {
          const provider = ((options && options.executionProviders) || ["cpu"])[0];
          if (${JSON.stringify(failingProvider)} !== null && provider === ${JSON.stringify(failingProvider)}) {
            throw new Error("provider " + provider + " failed to initialize");
          }
          if (!String(model).endsWith("add.onnx")) throw new Error("unexpected model " + model);
          return new InferenceSession();
        }
        async run() { return {}; }
        async release() {}
      }
      module.exports = { InferenceSession };`
    );
    return "./fake-ort.js";
  }

  function recorderSink(): ProbeSink & { last: RuntimeProbeResult | null } {
    let last: RuntimeProbeResult | null = null;
    const sink: ProbeSink & { last: RuntimeProbeResult | null } = {
      post(message) {
        last = message;
      },
      exit() {
        /* no-op for tests */
      },
      get last() {
        return last;
      },
    };
    return sink;
  }

  it("initializes every declared provider on the health graph and reports each one", async () => {
    const entryModule = writeFakeOrt(null);
    const sink = recorderSink();
    await dispatchProbeMessage(
      {
        type: "probe",
        requestId: "ort-1",
        runtimeRoot,
        entryModule,
        requiredExports: ["InferenceSession"],
        executionProviders: ["dml", "cpu"],
        healthGraphPath: "health/add.onnx",
      },
      sink
    );
    expect(sink.last?.ok).toBe(true);
    expect(sink.last?.providers).toEqual([
      { name: "dml", initialized: true },
      { name: "cpu", initialized: true },
    ]);
  });

  it("fails closed when a declared provider cannot initialize on the health graph", async () => {
    const entryModule = writeFakeOrt("dml");
    const sink = recorderSink();
    await dispatchProbeMessage(
      {
        type: "probe",
        requestId: "ort-2",
        runtimeRoot,
        entryModule,
        requiredExports: ["InferenceSession"],
        executionProviders: ["dml", "cpu"],
        healthGraphPath: "health/add.onnx",
      },
      sink
    );
    expect(sink.last?.ok).toBe(false);
    expect(sink.last?.errorMessage).toMatch(/dml/i);
    expect(sink.last?.providers).toEqual([
      { name: "dml", initialized: false },
      { name: "cpu", initialized: true },
    ]);
  });

  it("always checks cpu even when it was not declared, and fails when the health graph is missing", async () => {
    const entryModule = writeFakeOrt(null);
    const sink = recorderSink();
    await dispatchProbeMessage(
      { type: "probe", requestId: "ort-3", runtimeRoot, entryModule, requiredExports: ["InferenceSession"], executionProviders: ["dml"], healthGraphPath: "health/add.onnx" },
      sink
    );
    expect(sink.last?.providers).toEqual([
      { name: "dml", initialized: true },
      { name: "cpu", initialized: true },
    ]);
    fs.rmSync(path.join(runtimeRoot, "health", "add.onnx"));
    await dispatchProbeMessage(
      { type: "probe", requestId: "ort-4", runtimeRoot, entryModule, requiredExports: ["InferenceSession"], executionProviders: ["cpu"], healthGraphPath: "health/add.onnx" },
      sink
    );
    expect(sink.last?.ok).toBe(false);
    expect(sink.last?.errorMessage).toMatch(/health graph/i);
  });
});

/* --------------------------------- helpers --------------------------------- */

function pngHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function input(modelRoot: string): GroundingModelProbeInput {
  return {
    runtimeRoot: "/rt",
    runtimeVersion: "1.18.0",
    modelRoot,
    modelVersion: "0.1.0",
    manifest: {
      schemaVersion: 1,
      runtimeId: "grounding-model-gui-actor-2b-fp16" as never,
      runtimeVersion: "0.1.0",
      modelManifestVersion: 1,
      groundingContractVersion: 1,
      groundingAdapterId: "gui-actor-onnx",
      groundingAdapterVersion: "1.0.0",
      modelArchitecture: "gui-actor-2b-qwen2vl",
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: "gui-actor-pointer-centroid-v1",
      calibrationRevision: CALIBRATION_REVISION,
      files: [{ path: "health/fixture.png", sizeBytes: 33, sha256: "1".repeat(64) }],
      license: { model: "mit", baseModel: "apache-2.0", baseModelId: "q" },
    },
  };
}

const WORKER_IDENTITY = {
  adapterId: "gui-actor-onnx", adapterVersion: "1.0.0", modelArchitecture: "gui-actor-2b-qwen2vl",
  runtimeId: "grounding-onnxruntime", runtimeVersion: "1.18.0", preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
  decodingRevision: "gui-actor-pointer-centroid-v1", calibrationRevision: CALIBRATION_REVISION, executionProvider: "cpu",
};

function resultPayload(nx: number, ny: number): Record<string, unknown> {
  return {
    requestKey: "health-probe",
    generation: 1,
    observationId: "health-probe",
    candidates: [{ nx, ny, score: 0.9 }],
    transform: { modelWidth: 640, modelHeight: 480, cropX: 0, cropY: 0, scaleX: 1, scaleY: 1, padX: 0, padY: 0 },
    identity: WORKER_IDENTITY,
    timings: { preprocessMs: 1, inferenceMs: 1, postprocessMs: 1 },
    outcome: "resolved",
  };
}

type GroundMode = "hit" | "outside-region" | "far-point" | "absent";

function fakeWorker(options: {
  ground?: GroundMode;
  onLoad?: (payload: Record<string, unknown>) => void;
}): { worker: GroundingWorkerProcess; state: { kills: number; grounds: number; loads: number } } {
  const state = { kills: 0, grounds: 0, loads: 0 };
  const listeners = new Set<(m: unknown) => void>();
  const reply = (message: unknown): void =>
    queueMicrotask(() => {
      for (const listener of [...listeners]) listener(message);
    });
  const points: Record<GroundMode, [number, number] | null> = {
    hit: [0.5, 0.4],
    // Inside the point tolerance (0.05) but outside the declared region [0.4..0.6, 0.3..0.5].
    "outside-region": [0.52, 0.53],
    // Inside the declared region but farther than the point tolerance from (0.5, 0.4).
    "far-point": [0.41, 0.31],
    absent: null,
  };
  const worker: GroundingWorkerProcess = {
    postMessage: (message) => {
      const { type, payload } = message as { type: string; payload: Record<string, unknown> };
      if (type === "load") {
        state.loads++;
        options.onLoad?.(payload);
        reply({ type: "loaded", payload: { adapterId: "gui-actor-onnx", provider: "cpu", availableProviders: ["cpu"], loadMs: 1, memoryEstimateBytes: 1, identity: WORKER_IDENTITY } });
      } else if (type === "ground") {
        state.grounds++;
        const point = points[options.ground ?? "hit"];
        reply(point ? { type: "result", payload: resultPayload(point[0], point[1]) } : { type: "result", payload: { ...resultPayload(0, 0), outcome: "target_not_found", candidates: [] } });
      } else if (type === "unload") {
        reply({ type: "unloaded" });
      }
    },
    on: (_e, listener) => {
      listeners.add(listener);
    },
    once: () => undefined,
    kill: () => {
      state.kills++;
    },
  };
  return { worker, state };
}

void GROUNDING_PROBE_BUDGET_MS;
