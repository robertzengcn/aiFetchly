// T07 / audit B07 / D05 / D06 (CU-INST-09/16, CU-VISION-10/13; design §7.7):
// the model activation probe must do more than load the model. It grounds the
// packaged health fixture through the worker and requires a resolved top
// candidate inside the expected region, within the 180 s probe budget; a model
// that loads but cannot inference never passes. The candidate manifest is
// handed to the probe (D05) — the probe never re-reads the producer
// `manifest.json` from disk. Every failure is `false`, and the worker is
// always torn down.
import { describe, it, expect, beforeEach } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  GROUNDING_PROBE_BUDGET_MS,
  probeGroundingModel,
  readGroundingHealthFixture,
  type GroundingModelProbeInput,
} from "@/service/computerUse/ComputerUseGroundingProbe";
import type { GroundingWorkerProcess } from "@/service/computerUse/ComputerUseGroundingClient";
import {
  GUI_ACTOR_DEFAULT_CALIBRATION,
  calibrationRevisionOf,
} from "@/childprocess/computer-use/GuiActorPostprocessor";

// Audit R06: the manifest's qualified calibration revision, never a constant.
const CALIBRATION_REVISION = calibrationRevisionOf(GUI_ACTOR_DEFAULT_CALIBRATION);

const IDENTITY = {
  adapterId: "gui-actor-onnx", adapterVersion: "1", modelArchitecture: "a", runtimeId: "r",
  runtimeVersion: "1", preprocessingRevision: "p", decodingRevision: "d", calibrationRevision: CALIBRATION_REVISION,
  executionProvider: "cpu",
};

/** PNG signature + IHDR header carrying the dimensions the probe reads. */
function pngHeader(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

// Shared `health-expected-v1` contract (plugin contracts/models).
const EXPECTED = {
  schemaVersion: 1,
  targetDescription: "the Save button",
  expectedPointNormalized: [0.5, 0.4],
  expectedRegionNormalized: { x: 0.4, y: 0.3, width: 0.2, height: 0.2 },
};

function resultPayload(nx: number, ny: number): { requestKey: string; generation: number; observationId: string; candidates: { nx: number; ny: number; score: number; }[]; transform: { modelWidth: number; modelHeight: number; cropX: number; cropY: number; scaleX: number; scaleY: number; padX: number; padY: number; }; identity: { adapterId: string; adapterVersion: string; modelArchitecture: string; runtimeId: string; runtimeVersion: string; preprocessingRevision: string; decodingRevision: string; calibrationRevision: string; executionProvider: string; }; timings: { preprocessMs: number; inferenceMs: number; postprocessMs: number; }; outcome: string; } {
  return {
    requestKey: "health-probe",
    generation: 1,
    observationId: "health-probe",
    candidates: [{ nx, ny, score: 0.9 }],
    transform: { modelWidth: 640, modelHeight: 480, cropX: 0, cropY: 0, scaleX: 1, scaleY: 1, padX: 0, padY: 0 },
    identity: IDENTITY,
    timings: { preprocessMs: 1, inferenceMs: 1, postprocessMs: 1 },
    outcome: "resolved",
  };
}

function fakeWorker(options: {
  load?: "ok" | "error" | "silent";
  ground?: "hit" | "miss" | "absent" | "silent" | "throw";
  onGround?: (payload: Record<string, unknown>) => void;
}): { worker: GroundingWorkerProcess; state: { kills: number; grounds: number; loads: number; }; } {
  const state = { kills: 0, grounds: 0, loads: 0 };
  const listeners = new Set<(m: unknown) => void>();
  const reply = (message: unknown) : void =>
    queueMicrotask(() => {
      for (const listener of [...listeners]) listener(message);
    });
  const worker: GroundingWorkerProcess = {
    postMessage: (message) => {
      const { type, payload } = message as { type: string; payload: Record<string, unknown> };
      if (type === "load") {
        state.loads++;
        if (options.load === "silent") return;
        reply(
          options.load === "error"
            ? { type: "error", payload: { requestKey: "load", code: "model_not_ready", message: "weights missing" } }
            : { type: "loaded", payload: { adapterId: "gui-actor-onnx", provider: "cpu", availableProviders: ["cpu"], loadMs: 1, memoryEstimateBytes: 1, identity: IDENTITY } }
        );
      } else if (type === "ground") {
        state.grounds++;
        options.onGround?.(payload);
        if (options.ground === "silent") return;
        if (options.ground === "throw") {
          reply({ type: "error", payload: { requestKey: "health-probe", code: "model_not_ready", message: "pipeline stage not implemented" } });
          return;
        }
        if (options.ground === "absent") {
          reply({ type: "result", payload: { ...resultPayload(0.5, 0.5), outcome: "target_not_found", candidates: [] } });
          return;
        }
        // The fixture's Save button sits at normalized (0.5, 0.4).
        reply({ type: "result", payload: options.ground === "miss" ? resultPayload(0.05, 0.9) : resultPayload(0.5, 0.4) });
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

let modelRoot: string;

beforeEach(async () => {
  modelRoot = await mkdtemp(path.join(tmpdir(), "cu-probe-"));
  await writeFixture();
});

async function writeFixture(expected: unknown = EXPECTED): Promise<void> {
  await mkdir(path.join(modelRoot, "health"), { recursive: true });
  await writeFile(path.join(modelRoot, "health", "fixture.png"), pngHeader(640, 480));
  await writeFile(path.join(modelRoot, "health", "expected.json"), JSON.stringify(expected));
}

function input(): GroundingModelProbeInput {
  return {
    runtimeRoot: "/rt",
    runtimeVersion: "1.18.0",
    modelRoot,
    modelVersion: "0.9.0",
    manifest: {
      schemaVersion: 1,
      runtimeId: "grounding-model-gui-actor-2b-int4" as never,
      runtimeVersion: "0.9.0",
      modelManifestVersion: 1,
      groundingContractVersion: 1,
      groundingAdapterId: "gui-actor-onnx",
      groundingAdapterVersion: "1",
      modelArchitecture: "a",
      preprocessingRevision: "p",
      decodingRevision: "d",
      calibrationRevision: CALIBRATION_REVISION,
      files: [{ path: "health/fixture.png", sizeBytes: 33, sha256: "1".repeat(64) }],
      license: { model: "mit", baseModel: "apache-2.0", baseModelId: "q" },
    },
  };
}

describe("readGroundingHealthFixture", () => {
  it("reads the PNG dimensions and the shared expectation (point + region)", async () => {
    const fixture = await readGroundingHealthFixture(modelRoot);
    expect(fixture).toEqual({
      imageBytes: expect.any(ArrayBuffer),
      imageWidth: 640,
      imageHeight: 480,
      targetDescription: "the Save button",
      expectedPointNormalized: { x: 0.5, y: 0.4 },
      expectedRegionNormalized: { x: 0.4, y: 0.3, width: 0.2, height: 0.2 },
      toleranceNormalized: 0.05,
    });
  });

  it("rejects a missing fixture, a non-PNG and a malformed expectation", async () => {
    const empty = await mkdtemp(path.join(tmpdir(), "cu-probe-empty-"));
    await expect(readGroundingHealthFixture(empty)).rejects.toThrow(/fixture/i);
    await mkdir(path.join(empty, "health"), { recursive: true });
    await writeFile(path.join(empty, "health", "fixture.png"), "not a png");
    await writeFile(path.join(empty, "health", "expected.json"), JSON.stringify(EXPECTED));
    await expect(readGroundingHealthFixture(empty)).rejects.toThrow(/PNG/i);
    await writeFile(path.join(empty, "health", "fixture.png"), pngHeader(640, 480));
    await writeFile(path.join(empty, "health", "expected.json"), JSON.stringify({ schemaVersion: 1, targetDescription: "x", expectedPointNormalized: [0.5, 0.5], expectedRegionNormalized: { x: 2, y: 0, width: 0.1, height: 0.1 } }));
    await expect(readGroundingHealthFixture(empty)).rejects.toThrow(/region/i);
    // Audit R06: the producer's old bare point array is not the shared contract.
    await writeFile(path.join(empty, "health", "expected.json"), JSON.stringify({ point: [0.5, 0.5] }));
    await expect(readGroundingHealthFixture(empty)).rejects.toThrow(/schemaVersion|targetDescription|expectedPoint/i);
    await rm(empty, { recursive: true, force: true });
  });
});

describe("probeGroundingModel (D05/D06)", () => {
  it("passes only after a fixture inference whose top candidate lands in the expected region", async () => {
    const { worker, state } = fakeWorker({ ground: "hit" });
    expect(await probeGroundingModel(() => worker, input(), { replyTimeoutMs: 2_000 })).toBe(true);
    expect(state).toMatchObject({ loads: 1, grounds: 1, kills: 1 });
  });

  it("D06: a model that loads but cannot inference never passes", async () => {
    for (const ground of ["throw", "absent", "miss", "silent"] as const) {
      const { worker, state } = fakeWorker({ ground });
      expect(await probeGroundingModel(() => worker, input(), { replyTimeoutMs: ground === "silent" ? 50 : 2_000 })).toBe(false);
      expect(state.kills).toBe(1);
      expect(state.loads).toBe(1);
    }
  });

  it("D05: the probe runs on the candidate manifest's identity, not a re-read of disk", async () => {
    const seen: Record<string, unknown>[] = [];
    const { worker } = fakeWorker({ ground: "hit", onGround: (payload) => seen.push(payload) });
    await probeGroundingModel(() => worker, input(), { replyTimeoutMs: 2_000 });
    expect(seen[0]).toMatchObject({
      requestKey: "health-probe",
      generation: 1,
      imageWidth: 640,
      imageHeight: 480,
      targetDescription: "the Save button",
    });
    expect((seen[0].imageBytes as ArrayBuffer).byteLength).toBe(33);
  });

  it("fails closed on a load error and still tears the worker down", async () => {
    const { worker, state } = fakeWorker({ load: "error" });
    expect(await probeGroundingModel(() => worker, input(), { replyTimeoutMs: 2_000 })).toBe(false);
    expect(state.kills).toBe(1);
  });

  it("fails closed when the worker never answers or cannot be forked, and when the fixture is missing", async () => {
    const { worker } = fakeWorker({ load: "silent" });
    expect(await probeGroundingModel(() => worker, input(), { replyTimeoutMs: 30 })).toBe(false);
    expect(await probeGroundingModel(() => { throw new Error("build output missing"); }, input(), { replyTimeoutMs: 30 })).toBe(false);
    await rm(path.join(modelRoot, "health"), { recursive: true, force: true });
    const { worker: ok } = fakeWorker({ ground: "hit" });
    expect(await probeGroundingModel(() => ok, input(), { replyTimeoutMs: 2_000 })).toBe(false);
  });

  it("uses the design's 180-second probe budget by default", () => {
    expect(GROUNDING_PROBE_BUDGET_MS).toBe(180_000);
  });
});
