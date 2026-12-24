// Audit B09 (design §5.6, §5.9, CU-VISION-05/07/09/12–16): both worker
// boundaries validate the FULL reply shape. The loaded reply carries the
// immutable identity tuple; every result is bound to it (model, processing
// revisions, provider). A valid absence (target_not_found, no candidates) is
// a typed non-dispatchable outcome, not an error. A throwing cancel
// postMessage can no longer skip the rejection, quarantine or watchdog.
import { describe, it, expect } from "vitest";
import { ComputerUseGroundingClient, type GroundingWorkerProcess } from "@/service/computerUse/ComputerUseGroundingClient";
import { GroundingWorkerServer } from "@/childprocess/computer-use/GroundingWorker";
import type {
  GroundingModelIdentity,
  GroundingWorkerInboundMessage,
  GroundingWorkerLoadResult,
  GroundingWorkerOutboundMessage,
} from "@/entityTypes/computerUseTypes";

const IDENTITY: GroundingModelIdentity = {
  adapterId: "test-fixture",
  adapterVersion: "1",
  modelArchitecture: "a",
  runtimeId: "r",
  runtimeVersion: "1",
  preprocessingRevision: "p",
  decodingRevision: "d",
  calibrationRevision: "c",
  executionProvider: "cpu",
};

const LOADED: GroundingWorkerLoadResult = {
  adapterId: "test-fixture",
  provider: "cpu",
  availableProviders: ["dml", "cpu"],
  loadMs: 3,
  memoryEstimateBytes: 4096,
  identity: IDENTITY,
};

function makeFakeWorker(options: { throwOnPost?: boolean } = {}): {
  worker: GroundingWorkerProcess;
  killed: { count: number };
  posted: unknown[];
  reply: (message: unknown) => void;
} {
  const listeners: Array<(message: unknown) => void> = [];
  const exitListeners: Array<(code: number) => void> = [];
  const posted: unknown[] = [];
  const killed = { count: 0 };
  const worker: GroundingWorkerProcess = {
    postMessage: (message: unknown) => {
      if (options.throwOnPost) throw new Error("port closed");
      posted.push(message);
    },
    on: (_event, listener) => {
      listeners.push(listener);
    },
    once: (_event, listener) => {
      exitListeners.push(listener);
    },
    kill: () => {
      killed.count++;
      for (const listener of exitListeners) listener(0);
    },
  };
  return {
    worker,
    killed,
    posted,
    reply: (message: unknown): void => {
      for (const listener of [...listeners]) listener(message);
    },
  };
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

const LOAD_REQUEST = {
  adapterId: "test-fixture",
  adapterVersion: "1.0.0",
  runtimeRoot: "/r",
  runtimeVersion: "1",
  modelRoot: "/m",
  modelVersion: "1",
  preferredProviders: ["cpu"],
  calibration: { ambiguityRatio: 0.85, absenceThreshold: 0.2 },
  maxPixels: 2_000_000,
};

const GROUND_REQUEST = {
  requestKey: "rk-1",
  generation: 2,
  observationId: "obs-1",
  imageBytes: new ArrayBuffer(16),
  imageWidth: 100,
  imageHeight: 100,
  targetDescription: "target",
  maxPixels: 2_000_000,
};

function resultPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    requestKey: "rk-1",
    generation: 2,
    observationId: "obs-1",
    candidates: [{ nx: 0.5, ny: 0.5, score: 0.9 }],
    transform: { modelWidth: 112, modelHeight: 112, cropX: 0, cropY: 0, scaleX: 1.12, scaleY: 1.12, padX: 0, padY: 0 },
    identity: IDENTITY,
    timings: { preprocessMs: 1, inferenceMs: 1, postprocessMs: 1 },
    outcome: "resolved",
    ...overrides,
  };
}

async function loadedClient(fake = makeFakeWorker()): Promise<ComputerUseGroundingClient> {
  const client = new ComputerUseGroundingClient(() => fake.worker, { replyTimeoutMs: 5_000, cancelWatchdogMs: 10 });
  const load = client.load(LOAD_REQUEST);
  await tick();
  fake.reply({ type: "loaded", payload: LOADED });
  await load;
  return client;
}

describe("B09: loaded reply validation", () => {
  it("a loaded payload with only a provider string is rejected as model_not_ready", async () => {
    const fake = makeFakeWorker();
    const client = new ComputerUseGroundingClient(() => fake.worker, { replyTimeoutMs: 5_000 });
    const load = client.load(LOAD_REQUEST);
    await tick();
    fake.reply({ type: "loaded", payload: { provider: "cpu" } });
    await expect(load).rejects.toThrow(/model_not_ready|loaded/i);
  });

  it.each([
    ["a missing identity", { ...LOADED, identity: undefined }],
    ["an incomplete identity tuple", { ...LOADED, identity: { ...IDENTITY, decodingRevision: "" } }],
    ["a non-finite loadMs", { ...LOADED, loadMs: Number.NaN }],
    ["a negative memory estimate", { ...LOADED, memoryEstimateBytes: -1 }],
    ["a non-array provider list", { ...LOADED, availableProviders: "cpu" }],
    ["an identity whose executionProvider is not the active provider", { ...LOADED, identity: { ...IDENTITY, executionProvider: "dml" } }],
  ])("%s is rejected", async (_label, payload) => {
    const fake = makeFakeWorker();
    const client = new ComputerUseGroundingClient(() => fake.worker, { replyTimeoutMs: 5_000 });
    const load = client.load(LOAD_REQUEST);
    await tick();
    fake.reply({ type: "loaded", payload });
    await expect(load).rejects.toThrow();
  });

  it("a valid loaded reply resolves and records the identity for result binding", async () => {
    const client = await loadedClient();
    expect(client.loadedIdentity).toEqual(IDENTITY);
  });
});

describe("B09: result reply validation and identity binding", () => {
  it.each([
    ["a different calibration revision", { identity: { ...IDENTITY, calibrationRevision: "other" } }],
    ["a different model architecture", { identity: { ...IDENTITY, modelArchitecture: "gui-actor-3b" } }],
    ["a different execution provider", { identity: { ...IDENTITY, executionProvider: "dml" } }],
    ["a missing identity", { identity: undefined }],
    ["an unknown outcome", { outcome: "maybe" }],
    ["resolved with no candidates", { outcome: "resolved", candidates: [] }],
    ["ambiguous with a single candidate", { outcome: "target_ambiguous", candidates: [{ nx: 0.5, ny: 0.5, score: 0.9 }] }],
    ["a transform without padding fields", { transform: { modelWidth: 112, modelHeight: 112, cropX: 0, cropY: 0, scaleX: 1, scaleY: 1 } }],
    ["a negative crop origin", { transform: { modelWidth: 112, modelHeight: 112, cropX: -1, cropY: 0, scaleX: 1, scaleY: 1, padX: 0, padY: 0 } }],
    ["a non-finite timing", { timings: { preprocessMs: 1, inferenceMs: Number.NaN, postprocessMs: 1 } }],
    ["an out-of-range candidate", { candidates: [{ nx: 1.5, ny: 0.5, score: 0.9 }] }],
    ["a non-finite candidate score", { candidates: [{ nx: 0.5, ny: 0.5, score: Number.POSITIVE_INFINITY }] }],
  ])("%s is rejected", async (_label, overrides) => {
    const fake = makeFakeWorker();
    const client = await loadedClient(fake);
    const ground = client.ground(GROUND_REQUEST);
    await tick();
    fake.reply({ type: "result", payload: resultPayload(overrides) });
    await expect(ground).rejects.toThrow();
  });

  it.each([
    ["target_not_found", []],
    ["target_ambiguous", [{ nx: 0.2, ny: 0.5, score: 0.9 }, { nx: 0.8, ny: 0.5, score: 0.85 }]],
    ["resolved", [{ nx: 0.5, ny: 0.5, score: 0.9 }]],
  ])("a well-formed %s result with %j candidates resolves as a typed outcome", async (outcome, candidates) => {
    const fake = makeFakeWorker();
    const client = await loadedClient(fake);
    const ground = client.ground(GROUND_REQUEST);
    await tick();
    fake.reply({ type: "result", payload: resultPayload({ outcome, candidates }) });
    const result = await ground;
    expect(result.outcome).toBe(outcome);
    expect(result.candidates).toEqual(candidates);
    expect(result.identity).toEqual(IDENTITY);
  });

  it("R06: a typed absence never carries candidates — target_not_found with a candidate is rejected", async () => {
    const fake = makeFakeWorker();
    const client = await loadedClient(fake);
    const ground = client.ground(GROUND_REQUEST);
    await tick();
    fake.reply({
      type: "result",
      payload: resultPayload({ outcome: "target_not_found", candidates: [{ nx: 0.5, ny: 0.5, score: 0.01 }] }),
    });
    await expect(ground).rejects.toThrow(/target_not_found/);
  });
});

describe("B09: cancel survives a closed port", () => {
  it("a throwing cancel postMessage still rejects, quarantines and arms the watchdog", async () => {
    const fake = makeFakeWorker();
    const client = await loadedClient(fake);
    const ground = client.ground(GROUND_REQUEST);
    await tick();
    // The port closes after the request was posted.
    fake.worker.postMessage = () : never => {
      throw new Error("port closed");
    };
    client.cancel("rk-1");
    await expect(ground).rejects.toThrow(/cancelled/i);
    // Quarantined: no new native run on a worker whose previous run may live.
    await expect(client.ground({ ...GROUND_REQUEST, requestKey: "rk-2" })).rejects.toThrow(/cancelled run|fresh worker/i);
    // The watchdog still kills the worker after the grace period.
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(fake.killed.count).toBe(1);
  });

  it("a normal cancel still posts the cancel notice and rejects", async () => {
    const fake = makeFakeWorker();
    const client = await loadedClient(fake);
    const ground = client.ground(GROUND_REQUEST);
    await tick();
    client.cancel("rk-1");
    expect(fake.posted.some((m) => (m as { type?: string }).type === "cancel")).toBe(true);
    await expect(ground).rejects.toThrow(/cancelled/i);
  });
});

describe("B09: worker boundary", () => {
  const LOAD_PAYLOAD = {
    adapterId: "test-fixture",
    adapterVersion: "1.0.0",
    runtimeRoot: "/runtime",
    runtimeVersion: "1.0.0",
    modelRoot: "/model",
    modelVersion: "1.0.0",
    preferredProviders: ["cpu"],
    calibration: { ambiguityRatio: 0.85, absenceThreshold: 0.2 },
    maxPixels: 2_000_000,
  };

  it("the loaded reply carries the adapter's full identity for the active provider", async () => {
    const sent: GroundingWorkerOutboundMessage[] = [];
    const server = new GroundingWorkerServer((message) => sent.push(message));
    await server.handle({ type: "load", payload: LOAD_PAYLOAD } as GroundingWorkerInboundMessage);
    const loaded = sent.find((m) => m.type === "loaded");
    if (!loaded || loaded.type !== "loaded") throw new Error("expected a loaded reply");
    expect(loaded.payload.identity.adapterId).toBe("test-fixture");
    expect(loaded.payload.identity.executionProvider).toBe(loaded.payload.provider);
    for (const field of ["adapterVersion", "modelArchitecture", "runtimeId", "runtimeVersion", "preprocessingRevision", "decodingRevision", "calibrationRevision"] as const) {
      expect(typeof loaded.payload.identity[field]).toBe("string");
      expect(loaded.payload.identity[field].length).toBeGreaterThan(0);
    }
  });

  it("a ground request with an out-of-bounds crop is refused at the worker boundary", async () => {
    const sent: GroundingWorkerOutboundMessage[] = [];
    const server = new GroundingWorkerServer((message) => sent.push(message));
    await server.handle({ type: "load", payload: LOAD_PAYLOAD } as GroundingWorkerInboundMessage);
    await server.handle({
      type: "ground",
      payload: { ...GROUND_REQUEST, crop: { x: 50, y: 50, width: 200, height: 200 } },
    } as GroundingWorkerInboundMessage);
    const last = sent[sent.length - 1];
    expect(last.type).toBe("error");
    if (last.type !== "error") throw new Error("unreachable");
    expect(last.payload.code).toBe("request_invalid");
  });
});
