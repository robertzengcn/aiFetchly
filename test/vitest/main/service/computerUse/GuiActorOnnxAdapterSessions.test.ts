// test/vitest/main/service/computerUse/GuiActorOnnxAdapterSessions.test.ts
//
// Audit B08 (design §5.2–§5.6, §11.2): smart_resize must never produce a
// degenerate shape, unsupported crop/budget combinations fail with a typed
// error, partially created ONNX sessions are released before provider
// fallback, and the adapter fails closed with an explicit "pipeline stage
// not implemented for this export" error instead of sending raw image bytes
// to a session. Everything here runs against synthetic files and fake ORT
// sessions — no real weights or native onnxruntime are involved.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  smartResize,
  buildPreprocessingTransform,
  computeTensorGeometry,
} from "@/childprocess/computer-use/GuiActorPreprocessor";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";
import {
  ProviderSessionSet,
} from "@/childprocess/computer-use/grounding/ProviderSessionSet";
import {
  GuiActorOnnxAdapter,
  GUI_ACTOR_ADAPTER_ID,
  GUI_ACTOR_ADAPTER_VERSION,
  GUI_ACTOR_ARCHITECTURE,
} from "@/childprocess/computer-use/grounding/GuiActorOnnxAdapter";
import {
  GUI_ACTOR_PREPROCESSING_REVISION,
} from "@/childprocess/computer-use/GuiActorPreprocessor";
import {
  GUI_ACTOR_DECODING_REVISION,
} from "@/childprocess/computer-use/GuiActorPostprocessor";
import {
  GroundingAdapterError,
  type AdapterGroundRequest,
  type AdapterLoadContext,
  type OnnxSessionLike,
} from "@/childprocess/computer-use/grounding/GroundingModelAdapter";

/* ------------------------------ smart_resize ------------------------------ */

describe("B08: smartResize degenerate and unsupported geometries", () => {
  it("never returns a zero dimension for a 1×100 source (reference ceil upscale)", () => {
    expect(smartResize(1, 100)).toEqual({ height: 28, width: 560 });
  });

  it("upscales a 10×10 source to exactly min_pixels with the reference ceil math", () => {
    const result = smartResize(10, 10);
    expect(result).toEqual({ height: 56, width: 56 });
    expect(result.height * result.width).toBe(3_136);
  });

  it("rejects aspect ratios beyond the reference limit with a typed error", () => {
    expect(() => smartResize(1, 201)).toThrow(ComputerUseError);
    expect(() => smartResize(1, 201)).toThrow(/aspect ratio/);
    expect(() => smartResize(1, 200)).not.toThrow();
  });

  it("rejects non-finite dimensions instead of returning NaN geometry", () => {
    expect(() => smartResize(Number.NaN, 100)).toThrow(ComputerUseError);
    expect(() => smartResize(100, Number.POSITIVE_INFINITY)).toThrow(ComputerUseError);
    expect(() => smartResize(0, 100)).toThrow(ComputerUseError);
  });

  it("fails closed when the budget cannot be satisfied (100×100 at 700 px)", () => {
    expect(() =>
      smartResize(100, 100, { factor: 28, minPixels: 3_136, maxPixels: 700 })
    ).toThrow(/budget|degenerate/);
  });

  it("rejects a config whose min_pixels exceeds max_pixels", () => {
    expect(() =>
      smartResize(100, 100, { factor: 28, minPixels: 3_136, maxPixels: 2_000 })
    ).toThrow(ComputerUseError);
  });
});

describe("B08: buildPreprocessingTransform budget and padding validation", () => {
  const base = {
    sourceWidth: 1920,
    sourceHeight: 1080,
    cropX: 0,
    cropY: 0,
    pixelBudget: 2_000_000,
  };

  it("builds the §11.2 transform and records independent per-axis scales", () => {
    const transform = buildPreprocessingTransform(base);
    expect(transform).toEqual({
      modelWidth: 1876,
      modelHeight: 1036,
      cropX: 0,
      cropY: 0,
      scaleX: 1876 / 1920,
      scaleY: 1036 / 1080,
      padX: 0,
      padY: 0,
    });
  });

  it("rejects a pixel budget below the model's min_pixels (unsupported combo)", () => {
    expect(() => buildPreprocessingTransform({ ...base, pixelBudget: 1_000 })).toThrow(
      /budget/
    );
    expect(() =>
      buildPreprocessingTransform({ ...base, pixelBudget: Number.NaN })
    ).toThrow(ComputerUseError);
    expect(() => buildPreprocessingTransform({ ...base, pixelBudget: 0 })).toThrow(
      ComputerUseError
    );
  });

  it("rejects an extreme-aspect crop (1×300) as an unsupported crop/budget combination", () => {
    expect(() =>
      buildPreprocessingTransform({
        ...base,
        sourceWidth: 300,
        sourceHeight: 1,
      })
    ).toThrow(/aspect ratio/);
  });

  it("rejects negative or non-finite crop origins and padding", () => {
    expect(() => buildPreprocessingTransform({ ...base, cropX: -1 })).toThrow(
      ComputerUseError
    );
    expect(() =>
      buildPreprocessingTransform({ ...base, padX: Number.NaN })
    ).toThrow(ComputerUseError);
    expect(() => buildPreprocessingTransform({ ...base, padY: -4 })).toThrow(
      ComputerUseError
    );
  });

  it("keeps crop origins and padding in the record", () => {
    const transform = buildPreprocessingTransform({
      ...base,
      cropX: 10,
      cropY: 20,
      padX: 28,
      padY: 0,
    });
    expect(transform.cropX).toBe(10);
    expect(transform.cropY).toBe(20);
    expect(transform.padX).toBe(28);
    expect(transform.padY).toBe(0);
  });
});

describe("B08: tensor geometry record", () => {
  it("describes the pixel tensor and merged-token grid for a transform", () => {
    const transform = buildPreprocessingTransform({
      sourceWidth: 1920,
      sourceHeight: 1080,
      cropX: 0,
      cropY: 0,
      pixelBudget: 2_000_000,
    });
    const geometry = computeTensorGeometry(transform, 2_000_000);
    expect(geometry).toEqual({
      modelWidth: 1876,
      modelHeight: 1036,
      pixelBudget: 2_000_000,
      patchSize: 14,
      mergeSize: 2,
      temporalPatchSize: 2,
      patchGridWidth: 67,
      patchGridHeight: 37,
      mergedTokenCount: 67 * 37,
      pixelTensorShape: [3, 2, 1036, 1876],
    });
  });
});

/* --------------------------- fake onnxruntime root --------------------------- */

interface FakeSessionState {
  released: number;
  runCalls: Array<Record<string, unknown>>;
}

function createFakeRuntime(root: string, options: {
  failPointerFor?: string[];
  failRun?: boolean;
}): { sessions: Map<string, FakeSessionState>; created: string[] } {
  const state = {
    sessions: new Map<string, FakeSessionState>(),
    created: [] as string[],
  };
  mkdirSync(root, { recursive: true });
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({
      runtimeId: "grounding-onnxruntime",
      runtimeVersion: "1.18.0",
      entryModule: "./fake-ort.js",
      executionProviders: ["dml", "cpu"],
    })
  );
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fake-ort" }));
  writeFileSync(
    join(root, "fake-ort.js"),
    `
const state = globalThis.__fakeOrtState;
exports.InferenceSession = {
  async create(model, opts) {
    const provider = (opts && opts.executionProviders && opts.executionProviders[0]) || "cpu";
    const name = String(model).split("/").pop();
    const key = name + "@" + provider;
    if (name === "pointer_head.onnx" && state.failPointerFor.includes(provider)) {
      throw new Error("fake pointer session init failed on " + provider);
    }
    // Only successfully created sessions are recorded.
    state.created.push(key);
    const session = state.sessions.get(key) || { released: 0, runCalls: [] };
    state.sessions.set(key, session);
    const s = {
      async run(feeds) {
        if (state.failRun) throw new Error("fake provider lost");
        session.runCalls.push(feeds);
        return { pointer: { data: new Float32Array([1]), dims: [1, 1] } };
      },
      async release() {
        session.released += 1;
      },
    };
    return s;
  },
};
`
  );
  (globalThis as Record<string, unknown>).__fakeOrtState = {
    sessions: state.sessions,
    created: state.created,
    failPointerFor: options.failPointerFor ?? [],
    failRun: options.failRun ?? false,
  };
  return state;
}

function createFakeModelRoot(root: string): void {
  for (const dir of ["graph", "tokenizer", "preprocessing", "health"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  writeFileSync(
    join(root, "manifest.json"),
    JSON.stringify({
      modelArchitecture: GUI_ACTOR_ARCHITECTURE,
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: GUI_ACTOR_DECODING_REVISION,
      calibrationRevision: "gui-actor-calib-a0.850-t0.200",
      graphInputs: { image: "pixel_values", text: "input_ids" },
      pointerOutput: "pointer",
    })
  );
  // Distinct sizes so the memory estimate is observable.
  writeFileSync(join(root, "graph", "vision_encoder.onnx"), Buffer.alloc(4096, 1));
  writeFileSync(join(root, "graph", "decoder.onnx"), Buffer.alloc(2048, 2));
  writeFileSync(join(root, "graph", "pointer_head.onnx"), Buffer.alloc(1024, 3));
  writeFileSync(join(root, "tokenizer", "tokenizer.json"), "{}");
  writeFileSync(join(root, "preprocessing", "preprocessor_config.json"), "{}");
  writeFileSync(join(root, "health", "fixture.png"), Buffer.alloc(16, 4));
  writeFileSync(join(root, "health", "expected.json"), "{}");
}

function loadContext(root: string, providers: string[] = ["cpu"]): AdapterLoadContext {
  return {
    runtimeRoot: join(root, "runtime"),
    runtimeVersion: "1.18.0",
    modelRoot: join(root, "model"),
    modelVersion: "1.0.0",
    preferredProviders: providers,
    calibration: { ambiguityRatio: 0.85, absenceThreshold: 0.2 },
  };
}

function groundRequest(overrides: Partial<AdapterGroundRequest> = {}): AdapterGroundRequest {
  return {
    requestKey: "rk-1",
    generation: 1,
    observationId: "obs-1",
    imageBytes: new ArrayBuffer(64),
    imageWidth: 640,
    imageHeight: 480,
    targetDescription: "the Save button",
    maxPixels: 2_000_000,
    ...overrides,
  };
}

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = mkdtempSync(join(tmpdir(), "gui-actor-adapter-"));
  delete (globalThis as Record<string, unknown>).__fakeOrtState;
});

afterEach(() => {
  delete (globalThis as Record<string, unknown>).__fakeOrtState;
  rmSync(tmpRoot, { recursive: true, force: true });
});

/* ------------------------------ adapter load ------------------------------ */

describe("B08: GuiActorOnnxAdapter load releases partial sessions and records memory", () => {
  it("releases the decoder when the pointer session fails, then falls back to CPU", async () => {
    const fake = createFakeRuntime(join(tmpRoot, "runtime"), { failPointerFor: ["dml"] });
    createFakeModelRoot(join(tmpRoot, "model"));
    const adapter = new GuiActorOnnxAdapter();
    const loaded = await adapter.load(loadContext(tmpRoot, ["dml"]));

    expect(loaded.provider).toBe("cpu");
    expect(loaded.availableProviders).toEqual(["dml", "cpu"]);
    expect(adapter.activeProvider).toBe("cpu");
    // The DML decoder was opened, then released before the CPU fallback.
    expect(fake.sessions.get("decoder.onnx@dml")?.released).toBe(1);
    expect(fake.sessions.get("decoder.onnx@cpu")?.released).toBe(0);
    expect(fake.created).toEqual([
      "decoder.onnx@dml",
      "decoder.onnx@cpu",
      "pointer_head.onnx@cpu",
    ]);
    await adapter.unload();
    expect(fake.sessions.get("decoder.onnx@cpu")?.released).toBe(1);
    expect(fake.sessions.get("pointer_head.onnx@cpu")?.released).toBe(1);
  });

  it("records the weights bytes on disk as the memory estimate", async () => {
    createFakeRuntime(join(tmpRoot, "runtime"), {});
    createFakeModelRoot(join(tmpRoot, "model"));
    const adapter = new GuiActorOnnxAdapter();
    const loaded = await adapter.load(loadContext(tmpRoot));
    const decoderBytes = statSync(join(tmpRoot, "model", "graph", "decoder.onnx")).size;
    const pointerBytes = statSync(join(tmpRoot, "model", "graph", "pointer_head.onnx")).size;
    expect(loaded.memoryEstimateBytes).toBe(decoderBytes + pointerBytes);
    expect(loaded.memoryEstimateBytes).toBeGreaterThan(0);
    expect(loaded.loadMs).toBeGreaterThanOrEqual(0);
    await adapter.unload();
  });

  it("fails with backend_unavailable when no provider initializes, releasing every decoder", async () => {
    const fake = createFakeRuntime(join(tmpRoot, "runtime"), { failPointerFor: ["dml", "cpu"] });
    createFakeModelRoot(join(tmpRoot, "model"));
    const adapter = new GuiActorOnnxAdapter();
    const failure = await adapter.load(loadContext(tmpRoot, ["dml"])).catch((e) => e);
    expect(failure).toBeInstanceOf(GroundingAdapterError);
    expect(failure.adapterError.code).toBe("backend_unavailable");
    expect(fake.sessions.get("decoder.onnx@dml")?.released).toBe(1);
    expect(fake.sessions.get("decoder.onnx@cpu")?.released).toBe(1);
  });
});

/* ------------------------------ adapter ground ------------------------------ */

describe("B08: GuiActorOnnxAdapter ground fails closed instead of sending raw bytes", () => {
  it("rejects with an explicit typed 'pipeline stage not implemented' error and never runs a session", async () => {
    const fake = createFakeRuntime(join(tmpRoot, "runtime"), {});
    createFakeModelRoot(join(tmpRoot, "model"));
    const adapter = new GuiActorOnnxAdapter();
    await adapter.load(loadContext(tmpRoot));
    const pointer = fake.sessions.get("pointer_head.onnx@cpu");

    const failure = await adapter.ground(groundRequest()).catch((e) => e);
    expect(failure).toBeInstanceOf(GroundingAdapterError);
    expect(failure.adapterError.code).toBe("model_not_ready");
    expect(failure.adapterError.message).toMatch(/pipeline stage not implemented for this export/);
    expect(failure.stage).toBe("image_decode");
    expect(pointer?.runCalls ?? []).toHaveLength(0);
    await adapter.unload();
  });

  it("attaches the actual tensor geometry of the crop/budget to the typed failure", async () => {
    createFakeRuntime(join(tmpRoot, "runtime"), {});
    createFakeModelRoot(join(tmpRoot, "model"));
    const adapter = new GuiActorOnnxAdapter();
    await adapter.load(loadContext(tmpRoot));
    const failure = await adapter
      .ground(
        // A 560×560 crop needs a source image that contains it (the default
        // 640×480 request is rejected by the crop-bounds validator before any
        // geometry is computed).
        groundRequest({
          imageWidth: 1280,
          imageHeight: 1024,
          crop: { x: 100, y: 50, width: 560, height: 560 },
          maxPixels: 2_000_000,
        })
      )
      .catch((e) => e);
    expect(failure.tensorGeometry).toEqual({
      modelWidth: 560,
      modelHeight: 560,
      pixelBudget: 2_000_000,
      patchSize: 14,
      mergeSize: 2,
      temporalPatchSize: 2,
      patchGridWidth: 20,
      patchGridHeight: 20,
      mergedTokenCount: 400,
      pixelTensorShape: [3, 2, 560, 560],
    });
    await adapter.unload();
  });

  it("rejects unsupported crop/budget combinations with request_invalid before any session runs", async () => {
    const fake = createFakeRuntime(join(tmpRoot, "runtime"), {});
    createFakeModelRoot(join(tmpRoot, "model"));
    const adapter = new GuiActorOnnxAdapter();
    await adapter.load(loadContext(tmpRoot));
    const pointer = fake.sessions.get("pointer_head.onnx@cpu");

    const aspect = await adapter
      .ground(groundRequest({ crop: { x: 0, y: 0, width: 300, height: 1 } }))
      .catch((e) => e);
    expect(aspect).toBeInstanceOf(GroundingAdapterError);
    expect(aspect.adapterError.code).toBe("request_invalid");
    expect(aspect.adapterError.message).toMatch(/aspect ratio/);

    const budget = await adapter
      .ground(groundRequest({ maxPixels: 1_000 }))
      .catch((e) => e);
    expect(budget).toBeInstanceOf(GroundingAdapterError);
    expect(budget.adapterError.code).toBe("request_invalid");
    expect(budget.adapterError.message).toMatch(/budget/);
    expect(pointer?.runCalls ?? []).toHaveLength(0);
    await adapter.unload();
  });

  it("reports the recorded identity with the actual provider and processing revisions", async () => {
    createFakeRuntime(join(tmpRoot, "runtime"), {});
    createFakeModelRoot(join(tmpRoot, "model"));
    const adapter = new GuiActorOnnxAdapter();
    await adapter.load(loadContext(tmpRoot));
    expect(adapter.identity(adapter.activeProvider)).toEqual({
      adapterId: GUI_ACTOR_ADAPTER_ID,
      adapterVersion: GUI_ACTOR_ADAPTER_VERSION,
      modelArchitecture: GUI_ACTOR_ARCHITECTURE,
      runtimeId: "grounding-onnxruntime",
      runtimeVersion: "1.18.0",
      preprocessingRevision: GUI_ACTOR_PREPROCESSING_REVISION,
      decodingRevision: GUI_ACTOR_DECODING_REVISION,
      calibrationRevision: "gui-actor-calib-a0.850-t0.200",
      executionProvider: "cpu",
    });
    await adapter.unload();
  });
});

/* ---------------------------- ProviderSessionSet ---------------------------- */

function fakeSession(name: string, log: string[], opts: { failRun?: boolean } = {}): OnnxSessionLike {
  return {
    async run(): Promise<{ pointer: { data: Float32Array; dims: number[] } }> {
      log.push(`run:${name}`);
      if (opts.failRun) throw new Error(`${name}: provider lost`);
      return { pointer: { data: new Float32Array([1]), dims: [1, 1] } };
    },
    async release(): Promise<void> {
      log.push(`release:${name}`);
    },
  };
}

describe("B08: ProviderSessionSet partial creation and provider loss", () => {
  it("releases the already-opened decoder when the pointer session fails to create", async () => {
    const log: string[] = [];
    const set = await ProviderSessionSet.create({
      provider: "dml",
      openDecoder: async () => fakeSession("decoder@dml", log),
      openPointer: async () => {
        throw new Error("pointer init failed on dml");
      },
    }).catch((e) => e);
    expect(set).toBeInstanceOf(GroundingAdapterError);
    expect(set.adapterError.code).toBe("backend_unavailable");
    expect(set.adapterError.message).toMatch(/dml/);
    expect(log).toEqual(["release:decoder@dml"]);
  });

  it("keeps both sessions when both initialize and runs the pointer session", async () => {
    const log: string[] = [];
    const set = await ProviderSessionSet.create({
      provider: "cpu",
      openDecoder: async () => fakeSession("decoder@cpu", log),
      openPointer: async () => fakeSession("pointer@cpu", log),
    });
    expect(set.provider).toBe("cpu");
    expect(set.lost).toBe(false);
    await set.run({});
    expect(log).toEqual(["run:pointer@cpu"]);
    await set.release();
    expect(log).toEqual(["run:pointer@cpu", "release:pointer@cpu", "release:decoder@cpu"]);
  });

  it("a failed run is a typed backend_unavailable, marks the provider lost and releases sessions", async () => {
    const log: string[] = [];
    const set = await ProviderSessionSet.create({
      provider: "dml",
      openDecoder: async () => fakeSession("decoder@dml", log),
      openPointer: async () => fakeSession("pointer@dml", log, { failRun: true }),
    });
    const failure = await set.run({}).catch((e) => e);
    expect(failure).toBeInstanceOf(GroundingAdapterError);
    expect(failure.adapterError.code).toBe("backend_unavailable");
    expect(failure.adapterError.message).toMatch(/dml/);
    expect(set.lost).toBe(true);
    expect(log).toEqual(["run:pointer@dml", "release:pointer@dml", "release:decoder@dml"]);
    // Mid-session provider loss is sticky: a worker restart is required (§5.5).
    const again = await set.run({}).catch((e) => e);
    expect(again.adapterError.code).toBe("backend_unavailable");
    expect(log.filter((l) => l.startsWith("run:"))).toHaveLength(1);
  });

  it("release is idempotent", async () => {
    const log: string[] = [];
    const set = await ProviderSessionSet.create({
      provider: "cpu",
      openDecoder: async () => fakeSession("decoder@cpu", log),
      openPointer: async () => fakeSession("pointer@cpu", log),
    });
    await set.release();
    await set.release();
    expect(log).toEqual(["release:pointer@cpu", "release:decoder@cpu"]);
  });
});
