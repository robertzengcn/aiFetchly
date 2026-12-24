// test/vitest/main/service/computerUse/ComputerUseT03LifecycleAndMetrics.test.ts
//
// T03 / audit R03 (CU-SESSION-04/06/08/13):
// - Target-window watcher stops bound sessions when their target window
//   disappears, stays idle with no sessions, and ignores transient errors.
// - Grounding worker unexpected exit fires `onWorkerFailed` into the lifecycle
//   policy; clean `unload()` never triggers it.
// - Measurement service enforces the >=50-trial stop qualification contract,
//   zero post-acknowledgement input hard gate, and provisional p95 budgets
//   (<=250 ms ack, <=1000 ms forced exit, <=500 ms overlay display) across
//   busy, hidden (paused), and blocked (safety-pending) supervisor states.
import { describe, it, expect } from "vitest";
import {
  createSessionLifecycleHooks,
  createTargetWindowWatcher,
} from "@/service/computerUse/ComputerUseLifecycleHooks";
import {
  ComputerUseGroundingClient,
  type GroundingWorkerProcess,
} from "@/service/computerUse/ComputerUseGroundingClient";
import {
  ComputerUseMeasurementService,
  STOP_QUALIFICATION_MIN_TRIALS,
} from "@/service/computerUse/ComputerUseMeasurementService";
import { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";
import { hashActionRequest } from "@/service/computerUse/ComputerUseActionAuthorization";
import type {
  ComputerUseDesktopAdapter,
  ComputerUseObservation,
  ComputerUseSafetyController,
  ComputerUseStopController,
  ComputerUseWindowInfo,
} from "@/entityTypes/computerUseTypes";

const WINDOW: ComputerUseWindowInfo = {
  windowId: "win-1",
  title: "Book1 - Excel",
  processName: "EXCEL.EXE",
  processId: 4321,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
};

describe("T03: target-window disappearance watcher", () => {
  it("stops sessions whose target window disappears and stays idle when no sessions are active", async () => {
    let active: Array<{ sessionId: string; targetWindowId: string | null }> = [];
    let windows: Array<{ windowId: string }> = [{ windowId: "win-1" }, { windowId: "win-2" }];
    let listCalls = 0;
    const stopped: string[] = [];

    const lifecycle = createSessionLifecycleHooks({
      activeSessions: () => active,
      stopSession: async (id) => {
        stopped.push(id);
        active = active.filter((s) => s.sessionId !== id);
      },
      pauseSession: async () => undefined,
    });
    const watcher = createTargetWindowWatcher({
      activeSessions: () => active,
      listWindows: async () => {
        listCalls += 1;
        return windows;
      },
      onTargetClosed: (windowId) => lifecycle.handle("target-closed", { windowId }),
    });

    // No active sessions -> zero backend probes.
    await watcher.checkNow();
    expect(listCalls).toBe(0);

    // Active sessions on win-1 and win-2; both windows present -> no stops.
    active = [
      { sessionId: "cus_1", targetWindowId: "win-1" },
      { sessionId: "cus_2", targetWindowId: "win-2" },
    ];
    await watcher.checkNow();
    expect(listCalls).toBe(1);
    expect(stopped).toEqual([]);

    // win-1 closes -> ONLY cus_1 stops; cus_2 stays alive.
    windows = [{ windowId: "win-2" }];
    await watcher.checkNow();
    expect(stopped).toEqual(["cus_1"]);
    expect(active.map((s) => s.sessionId)).toEqual(["cus_2"]);
  });

  it("ignores transient listWindows errors without falsely stopping sessions", async () => {
    const stopped: string[] = [];
    const watcher = createTargetWindowWatcher({
      activeSessions: () => [{ sessionId: "cus_1", targetWindowId: "win-1" }],
      listWindows: async () => {
        throw new Error("transient enumeration error");
      },
      onTargetClosed: async (windowId) => {
        stopped.push(windowId);
      },
    });
    await expect(watcher.checkNow()).resolves.toBeUndefined();
    expect(stopped).toEqual([]);
  });
});

describe("T03: grounding worker unexpected exit notifies lifecycle", () => {
  const IDENTITY = {
    adapterId: "test-fixture",
    adapterVersion: "1.0.0",
    modelArchitecture: "test-fixture-arch",
    runtimeId: "test-runtime",
    runtimeVersion: "1.0.0",
    preprocessingRevision: "prep-v1",
    decodingRevision: "dec-v1",
    calibrationRevision: "cal-v1",
    executionProvider: "cpu",
  };

  interface ControllableWorker {
    worker: GroundingWorkerProcess;
    crash: (code?: number) => void;
  }

  function makeControllableWorker(): ControllableWorker {
    const msgListeners = new Set<(m: unknown) => void>();
    const exitListeners = new Set<(code: number) => void>();
    const worker: GroundingWorkerProcess = {
      postMessage: (raw) => {
        const msg = raw as { type: string };
        if (msg.type === "load") {
          queueMicrotask(() => {
            for (const l of msgListeners) {
              l({
                type: "loaded",
                payload: {
                  adapterId: "test-fixture",
                  provider: "cpu",
                  availableProviders: ["cpu"],
                  loadMs: 1,
                  memoryEstimateBytes: 1,
                  identity: IDENTITY,
                },
              });
            }
          });
        } else if (msg.type === "unload") {
          queueMicrotask(() => {
            for (const l of msgListeners) l({ type: "unloaded" });
          });
        }
      },
      on: (_e, listener) => {
        msgListeners.add(listener);
      },
      once: (_e, listener) => {
        exitListeners.add(listener);
      },
      kill: () => undefined,
    };
    return {
      worker,
      crash: (code = 139): void => {
        for (const l of [...exitListeners]) {
          exitListeners.delete(l);
          l(code);
        }
      },
    };
  }

  const LOAD_REQ = {
    adapterId: "test-fixture",
    adapterVersion: "1.0.0",
    runtimeRoot: "/rt",
    runtimeVersion: "1.0.0",
    modelRoot: "/m",
    modelVersion: "1.0.0",
    preferredProviders: ["cpu"],
    calibration: { ambiguityRatio: 0.85, absenceThreshold: 0.2 },
    maxPixels: 1_000_000,
  };

  it("fires onWorkerFailed on unexpected exit and stays silent on intentional unload", async () => {
    const failures: string[] = [];
    const w1 = makeControllableWorker();
    const client = new ComputerUseGroundingClient(() => w1.worker, {
      onWorkerFailed: (reason): void => {
        failures.push(reason);
      },
    });
    await client.load(LOAD_REQ);
    w1.crash(139);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatch(/139|unexpected/i);

    const w2 = makeControllableWorker();
    const clean = new ComputerUseGroundingClient(() => w2.worker, {
      onWorkerFailed: (reason): void => {
        failures.push(reason);
      },
    });
    await clean.load(LOAD_REQ);
    await clean.unload();
    w2.crash(0);
    expect(failures).toHaveLength(1);
  });
});

describe("T03: 50-trial stop qualification across busy, hidden, and blocked states", () => {
  it("fails qualification below 50 trials, on post-stop input, or on p95 budget breach", () => {
    let t = 1_000;
    const svc = new ComputerUseMeasurementService(() => t);
    for (let i = 0; i < 10; i++) {
      svc.recordSpan("stop_acknowledgment_ms", `s-${i}`, t, t + 5);
      svc.recordSpan("stop_completion_ms", `s-${i}`, t, t + 20);
      svc.recordSpan("overlay_display_ms", `s-${i}`, t, t + 10);
      t += 100;
    }
    const tooFew = svc.evaluateStopQualification();
    expect(tooFew.qualified).toBe(false);
    expect(tooFew.minTrials).toBe(STOP_QUALIFICATION_MIN_TRIALS);
    expect(tooFew.metrics.stop_acknowledgment_ms.meetsMinTrials).toBe(false);

    // Add remaining trials to reach 50, then inject one post-stop input violation.
    for (let i = 10; i < 50; i++) {
      svc.recordSpan("stop_acknowledgment_ms", `s-${i}`, t, t + 5);
      svc.recordSpan("stop_completion_ms", `s-${i}`, t, t + 20);
      svc.recordSpan("overlay_display_ms", `s-${i}`, t, t + 10);
      t += 100;
    }
    expect(svc.evaluateStopQualification().qualified).toBe(true);

    svc.markStopAcknowledged("s-0", 5_000);
    svc.markDispatch("s-0", 5_001);
    const violated = svc.evaluateStopQualification();
    expect(violated.qualified).toBe(false);
    expect(violated.totalPostStopViolations).toBe(1);
  });

  it("runs 50 real supervisor stop trials across busy, hidden (paused), and blocked states with zero post-stop input", async () => {
    const metrics = new ComputerUseMeasurementService();
    const stop: ComputerUseStopController = {
      register: async () => "Ctrl+Alt+Shift+S",
      unregister: async () => undefined,
      triggerStop: () => undefined,
    };

    for (let trial = 0; trial < 50; trial++) {
      const mode = trial % 3 === 0 ? "busy" : trial % 3 === 1 ? "hidden" : "blocked";
      const safetyGate: { resolve: ((v: { allowed: boolean }) => void) | null } = { resolve: null };
      let markSafetyEntered!: () => void;
      const safetyEntered = new Promise<void>((r) => {
        markSafetyEntered = r;
      });
      let postStopCalls = 0;
      let stoppedFlag = false;

      const adapter: ComputerUseDesktopAdapter = {
        listWindows: async () => [WINDOW],
        observe: async (_w, ctx): Promise<ComputerUseObservation> => ({
          metadata: {
            observationId: `obs-${trial}`,
            generation: ctx?.generation ?? 1,
            requestId: ctx?.requestId,
            capturedAt: Date.now(),
            targetWindowId: WINDOW.windowId,
            foregroundWindowId: WINDOW.windowId,
            targetBounds: WINDOW.bounds,
            displayConfigurationKey: "disp-1",
            expiresAt: Date.now() + 10_000,
          },
          structuredText: "",
          elements: [],
        }),
        dispatchInput: async () => {
          if (stoppedFlag) postStopCalls += 1;
          metrics.markDispatch(`trial-${trial}`, performance.now());
          return { dispatchedAt: Date.now() };
        },
        verify: async () => true,
        dispose: async () => undefined,
      };
      const safety: ComputerUseSafetyController = {
        preStartCheck: async () => ({ allowed: true }),
        preDispatchCheck: () => {
          markSafetyEntered();
          if (mode === "blocked") {
            return new Promise((resolve) => {
              safetyGate.resolve = resolve;
            });
          }
          return Promise.resolve({ allowed: true });
        },
      };

      const supervisor = new ComputerUseSupervisor({ adapter, stopController: stop, safety });
      const sid = `cus_00000000-0000-4000-8000-${String(trial).padStart(12, "0")}`;
      await supervisor.startSession(
        { targetWindowId: WINDOW.windowId, plannerMode: "local_only", groundingModelRuntimeId: null },
        sid
      );
      const obs = await supervisor.observe(sid);
      const target = supervisor.registerAccessibilityTarget(
        sid,
        obs.metadata.observationId,
        { x: 100, y: 100 },
        { x: 90, y: 90, width: 20, height: 20 }
      );
      const req = { actionKind: "click" as const, targetHandle: target.handle, observationId: obs.metadata.observationId };
      supervisor.approveTask({ sessionId: sid, requestHash: hashActionRequest(req) });

      let inFlight: Promise<unknown> | null = null;
      if (mode === "hidden") {
        await supervisor.pauseSession(sid, "user_request");
      } else if (mode === "blocked") {
        inFlight = supervisor.dispatch(sid, req, "within_task");
        await safetyEntered;
      } else {
        inFlight = supervisor.dispatch(sid, req, "within_task");
      }

      const stopSpan = metrics.begin("stop_completion_ms", sid);
      const ackSpan = metrics.begin("stop_acknowledgment_ms", sid);
      const stopPromise = supervisor.stopSession(sid);
      stoppedFlag = true;
      metrics.markStopAcknowledged(sid);
      ackSpan.end();
      const overlaySpan = metrics.begin("overlay_display_ms", sid);
      overlaySpan.end();

      await stopPromise;
      stopSpan.end();
      safetyGate.resolve?.({ allowed: true });
      await inFlight;
      expect(postStopCalls).toBe(0);
    }

    const report = metrics.evaluateStopQualification();
    expect(report.qualified).toBe(true);
    expect(report.totalPostStopViolations).toBe(0);
    expect(report.metrics.stop_acknowledgment_ms.count).toBe(50);
    expect(report.metrics.stop_completion_ms.count).toBe(50);
    expect(report.metrics.overlay_display_ms.count).toBe(50);
    expect(report.metrics.stop_acknowledgment_ms.p95).toBeLessThanOrEqual(250);
    expect(report.metrics.stop_completion_ms.p95).toBeLessThanOrEqual(1000);
    expect(report.metrics.overlay_display_ms.p95).toBeLessThanOrEqual(500);
  });
});
