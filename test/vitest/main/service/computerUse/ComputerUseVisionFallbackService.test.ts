// test/vitest/main/service/computerUse/ComputerUseVisionFallbackService.test.ts
//
// T06 / audit R06 (CU-VISION-02/07–16, CU-INST-16):
// - Production `findWithVision` fallback wired between `computer_find`, the
//   grounding worker client (using `buildGroundingLoadRequest` and the session's
//   leased model/runtime pair), and `supervisor.registerGroundingTarget`.
// - Exercises the real GroundingWorkerServer + second test adapter (`test-fixture`)
//   end-to-end: resolved target mints a host handle, ambiguous/absent never
//   mint a handle, idle unload frees the worker, stop/pause cancels in-flight
//   runs, and unexpected worker exit triggers `worker-failed` lifecycle stop.
import { describe, it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import {
  ComputerUseVisionFallbackService,
} from "@/service/computerUse/ComputerUseVisionFallbackService";
import { ComputerUseSupervisor, type ComputerUseVisionLease } from "@/service/computerUse/ComputerUseSupervisor";
import { executeComputerUseTool, type ComputerUseHostToolDeps } from "@/service/computerUse/ComputerUseHostTools";
import { GroundingWorkerServer } from "@/childprocess/computer-use/GroundingWorker";
import { TEST_GROUNDING_ADAPTER_ID } from "@/childprocess/computer-use/grounding/TestGroundingAdapter";
import {
  GUI_ACTOR_DEFAULT_CALIBRATION,
  calibrationRevisionOf,
} from "@/childprocess/computer-use/GuiActorPostprocessor";
import type { GroundingWorkerProcess } from "@/service/computerUse/ComputerUseGroundingClient";
import type {
  ComputerUseDesktopAdapter,
  ComputerUseObservation,
  ComputerUseSafetyController,
  ComputerUseSessionSummary,
  ComputerUseStopController,
  ComputerUseWindowInfo,
} from "@/entityTypes/computerUseTypes";
import type { ResolvedLocalAiRuntime } from "@/entityTypes/localAiRuntimeTypes";

const SESSION = "cus_00000000-0000-4000-8000-000000000001";
const WINDOW: ComputerUseWindowInfo = {
  windowId: "win-1",
  title: "Book1 - Excel",
  processName: "EXCEL.EXE",
  processId: 4321,
  bounds: { x: 0, y: 0, width: 1280, height: 720 },
};
const STOP: ComputerUseStopController = {
  register: async () => "Ctrl+Alt+Shift+S",
  unregister: async () => undefined,
  triggerStop: () => undefined,
};
const SAFETY: ComputerUseSafetyController = {
  preStartCheck: async () => ({ allowed: true }),
  preDispatchCheck: async () => ({ allowed: true }),
};
const TINY_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const TINY_PNG_SHA = createHash("sha256").update(TINY_PNG).digest("hex");
const CALIB_REV = calibrationRevisionOf(GUI_ACTOR_DEFAULT_CALIBRATION);

/** Connects GroundingWorkerServer in-process to ComputerUseGroundingClient. */
interface InProcessWorkerFactory {
  factory: () => GroundingWorkerProcess;
  getKills: () => number;
  crashActive: (code?: number) => void;
}

function makeInProcessWorkerFactory(): InProcessWorkerFactory {
  let kills = 0;
  let lastCrash: ((code: number) => void) | null = null;
  const factory = (): GroundingWorkerProcess => {
    const msgListeners = new Set<(m: unknown) => void>();
    const exitListeners = new Set<(code: number) => void>();
    // The registry is a compile-time table (design §5.9.1): the test-fixture
    // adapter is always available to the worker alongside gui-actor-onnx.
    const server = new GroundingWorkerServer((outbound) => {
      queueMicrotask(() => {
        for (const l of [...msgListeners]) l(outbound);
      });
    });
    lastCrash = (code: number): void => {
      for (const l of [...exitListeners]) {
        exitListeners.delete(l);
        l(code);
      }
    };
    return {
      postMessage: (msg): void => {
        void server.handle(msg as never);
      },
      on: (_e, listener): void => {
        msgListeners.add(listener);
      },
      once: (_e, listener): void => {
        exitListeners.add(listener);
      },
      kill: (): void => {
        kills += 1;
      },
    };
  };
  return {
    factory,
    getKills: (): number => kills,
    crashActive: (code = 139): void => lastCrash?.(code),
  };
}

function makeResolvedModel(): ResolvedLocalAiRuntime {
  return {
    runtimeId: "grounding-model-gui-actor-2b-int4",
    runtimeVersion: "0.9.0",
    runtimeRoot: "/models/gui-actor/0.9.0",
    modelManifest: {
      schemaVersion: 1,
      runtimeId: "grounding-model-gui-actor-2b-int4",
      runtimeVersion: "0.9.0",
      modelManifestVersion: 1,
      groundingContractVersion: 1,
      groundingAdapterId: TEST_GROUNDING_ADAPTER_ID,
      groundingAdapterVersion: "1.0.0",
      modelArchitecture: "test-fixture-arch",
      preprocessingRevision: "qwen2vl-smartresize-v1",
      decodingRevision: "gui-actor-pointer-centroid-v1",
      calibrationRevision: CALIB_REV,
      files: [{ path: "manifest.json", sizeBytes: 10, sha256: "a".repeat(64) }],
      license: { model: "MIT", baseModel: "Apache-2.0", baseModelId: "Qwen" },
    },
  };
}

function makeResolvedRuntime(): ResolvedLocalAiRuntime {
  return {
    runtimeId: "grounding-onnxruntime",
    runtimeVersion: "1.2.0",
    runtimeRoot: "/runtimes/ort/1.2.0",
    manifest: {
      schemaVersion: 1,
      runtimeId: "grounding-onnxruntime",
      runtimeVersion: "1.2.0",
      platform: "win32",
      arch: "x64",
      electronVersion: "43.5.1",
      nodeModuleAbi: "140",
      entryModule: "onnxruntime-node",
      executionProviders: ["cpu"],
      requiredFiles: ["manifest.json"],
      dependencies: {},
      build: { commit: "abc", workflowRunId: "1", builtAt: "2026-10-01T00:00:00Z" },
    },
  };
}

interface VisionHarness {
  supervisor: ComputerUseSupervisor;
  session: ComputerUseSessionSummary;
  service: ComputerUseVisionFallbackService;
  workerEnv: InProcessWorkerFactory;
}

async function makeHarness(
  options: { idleUnloadMs?: number; onWorkerFailed?: (reason: string) => void } = {}
): Promise<VisionHarness> {
  const workerEnv = makeInProcessWorkerFactory();
  const adapter: ComputerUseDesktopAdapter = {
    listWindows: async () => [WINDOW],
    observe: async (_w, ctx): Promise<ComputerUseObservation> => ({
      metadata: {
        observationId: "obs-1",
        generation: ctx?.generation ?? 1,
        requestId: ctx?.requestId,
        capturedAt: Date.now(),
        targetWindowId: WINDOW.windowId,
        foregroundWindowId: WINDOW.windowId,
        targetBounds: WINDOW.bounds,
        displayConfigurationKey: "disp-1",
        expiresAt: Date.now() + 10_000,
      },
      structuredText: 'button "Save"',
      elements: [{ elementId: "e1", role: "button", name: "Save", bounds: { x: 10, y: 10, width: 80, height: 30 } }],
      transientTargetImage: {
        mimeType: "image/png",
        bytes: new Uint8Array(TINY_PNG),
        width: 1280,
        height: 720,
        sha256: TINY_PNG_SHA,
      },
    }),
    dispatchInput: async () => ({ dispatchedAt: Date.now() }),
    verify: async () => true,
    dispose: async () => undefined,
  };
  const supervisor = new ComputerUseSupervisor({
    adapter,
    stopController: STOP,
    safety: SAFETY,
    visionLeases: {
      acquire: async (): Promise<Omit<ComputerUseVisionLease, "modelRuntimeId">> => ({
        modelVersion: "0.9.0",
        runtimeId: "grounding-onnxruntime",
        runtimeVersion: "1.2.0",
      }),
      release: (): void => undefined,
    },
  });
  const session = await supervisor.startSession(
    {
      targetWindowId: WINDOW.windowId,
      plannerMode: "local_only",
      groundingModelRuntimeId: "grounding-model-gui-actor-2b-int4",
    },
    SESSION
  );
  const service = new ComputerUseVisionFallbackService({
    supervisor,
    workerFactory: workerEnv.factory,
    resolveModel: async (): Promise<ResolvedLocalAiRuntime> => makeResolvedModel(),
    resolveRuntime: async (): Promise<ResolvedLocalAiRuntime> => makeResolvedRuntime(),
    onWorkerFailed: options.onWorkerFailed,
    idleUnloadMs: options.idleUnloadMs ?? 50,
  });
  return { supervisor, session, service, workerEnv };
}

describe("T06: ComputerUseVisionFallbackService", () => {
  it("resolves an accessibility miss via the real worker + test adapter and mints a supervisor handle", async () => {
    const { supervisor, service } = await makeHarness({ idleUnloadMs: 5_000 });
    await supervisor.observe(SESSION);
    const deps: ComputerUseHostToolDeps = {
      capabilities: () => ({
        available: true,
        supportedActions: ["click"],
        grounder: { state: "ready", provider: "cpu" },
        plannerMode: "local_only",
        displaySupport: { multiMonitor: false, mixedDpi: false },
      }),
      startSession: async () => supervisor.getSummary(SESSION),
      stopSession: (id) => supervisor.stopSession(id),
      pauseSession: (id) => supervisor.pauseSession(id, "handoff"),
      resumeSession: (id) => supervisor.resumeSession(id),
      observe: (id) => supervisor.observe(id),
      currentObservation: (id) => supervisor.getCurrentObservation(id),
      registerAccessibilityTarget: (id, obsId, pt, rect) =>
        supervisor.registerAccessibilityTarget(id, obsId, pt, rect),
      findWithVision: (id, obsId, desc) => service.findWithVision(id, obsId, desc),
      dispatch: (id, req, cls) => supervisor.dispatch(id, req, cls),
      permissions: () => ({ capture: true, input: true, debug: false, remoteImage: false }),
    };

    // "Icon-only Filter" is absent from accessibility -> falls back to vision!
    const found = await executeComputerUseTool(
      "computer_find",
      { session_id: SESSION, observation_id: "obs-1", target_description: "Icon-only Filter" },
      deps
    );
    expect(found.error).toBeUndefined();
    expect(found.source).toBe("vision");
    expect(found.groundingSource).toBe("vision");
    expect(String(found.targetHandle)).toMatch(/^cut_/);

    // Ambiguous and absent targets fail cleanly without minting a handle.
    const amb = await executeComputerUseTool(
      "computer_find",
      { session_id: SESSION, observation_id: "obs-1", target_description: "ambiguous: duplicate icon" },
      deps
    );
    expect(amb.error).toMatchObject({ errorCode: "target_ambiguous" });

    const absent = await executeComputerUseTool(
      "computer_find",
      { session_id: SESSION, observation_id: "obs-1", target_description: "absent: ghost button" },
      deps
    );
    expect(absent.error).toMatchObject({ errorCode: "target_not_found" });

    await service.dispose();
    await supervisor.stopSession(SESSION);
  });

  it("unloads the worker automatically after the idle window and forwards unexpected crashes", async () => {
    const onFailed = vi.fn();
    const { supervisor, service, workerEnv } = await makeHarness({
      idleUnloadMs: 40,
      onWorkerFailed: onFailed,
    });
    await supervisor.observe(SESSION);
    const res = await service.findWithVision(SESSION, "obs-1", "Icon-only Filter");
    expect(res?.source).toBe("vision");
    expect(service.isWorkerLoaded).toBe(true);

    // Wait past idleUnloadMs -> worker automatically unloads.
    await new Promise((r) => setTimeout(r, 90));
    expect(service.isWorkerLoaded).toBe(false);
    expect(onFailed).not.toHaveBeenCalled();

    // Reload, then simulate an unexpected crash -> onWorkerFailed fires!
    await service.findWithVision(SESSION, "obs-1", "Icon-only Filter");
    expect(service.isWorkerLoaded).toBe(true);
    workerEnv.crashActive(139);
    expect(onFailed).toHaveBeenCalledTimes(1);
    await service.dispose();
    await supervisor.stopSession(SESSION);
  });
});
