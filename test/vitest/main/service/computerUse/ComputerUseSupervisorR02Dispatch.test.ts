// test/vitest/main/service/computerUse/ComputerUseSupervisorR02Dispatch.test.ts
//
// Audit R02 (CU-SESSION-04–06, CU-VISION-05–06, CU-PERM-03–04):
// - Final revocation, ownership, freshness, authority, grant, and BOTH drag
//   endpoint checks must run contiguously with the adapter call (zero await
//   scheduling gap between final validation and dispatchInput).
// - Earlier synchronous guards must not yield between checks and state writes.
// - Owned pre-dispatch failures after AWAITING_AUTHORIZATION must consume the
//   grant and restore READY; stricter revoked states (PAUSED/STOPPED) must
//   never be overwritten.
// - Uncertain execution (revocation after adapter call started) is classified
//   separately from clean pre-dispatch cancellation/rejection.
import { describe, it, expect } from "vitest";
import { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";
import { ComputerUseTargetStore } from "@/service/computerUse/ComputerUseTargetStore";
import { ComputerUseTaskAuthority } from "@/service/computerUse/ComputerUseTaskAuthority";
import { hashActionRequest } from "@/service/computerUse/ComputerUseActionAuthorization";
import {
  ComputerUseError,
  type ComputerUseActionRequest,
  type ComputerUseDesktopAdapter,
  type ComputerUseObservation,
  type ComputerUseSafetyController,
  type ComputerUseSessionSummary,
  type ComputerUseStopController,
  type ComputerUseWindowInfo,
} from "@/entityTypes/computerUseTypes";

const WINDOW: ComputerUseWindowInfo = {
  windowId: "win-1",
  title: "Book1 - Excel",
  processName: "EXCEL.EXE",
  processId: 4321,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
};

const STOP: ComputerUseStopController = {
  register: async () => "Ctrl+Alt+Shift+S",
  unregister: async () => undefined,
  triggerStop: () => undefined,
};

function makeObservation(
  id: string,
  generation: number,
  now: number,
  ttlMs: number,
  requestId?: string
): ComputerUseObservation {
  return {
    metadata: {
      observationId: id,
      generation,
      requestId,
      capturedAt: now,
      targetWindowId: WINDOW.windowId,
      foregroundWindowId: WINDOW.windowId,
      targetBounds: WINDOW.bounds,
      displayConfigurationKey: "display-1",
      expiresAt: now + ttlMs,
    },
    structuredText: "",
    elements: [],
  };
}

function makeHarness(options: {
  initialNow?: number;
  observationTtlMs?: number;
  deferredSafety?: boolean;
  onDispatchInput?: () => Promise<{ dispatchedAt: number }>;
  assertAuthority?: (capability: "capture" | "input") => void;
} = {}): { supervisor: ComputerUseSupervisor; targetStore: ComputerUseTargetStore; taskAuthority: ComputerUseTaskAuthority; safetyEntered: Promise<void>; dispatchEntered: Promise<void>; getClock: () => number; advanceClock: (ms: number) => void; getDispatchCalls: () => number; getSafetyCalls: () => number; resolveSafety: (v: { allowed: boolean; errorCode?: "unsupported_target"; }) => void; } {
  let clock = options.initialNow ?? 10_000;
  let obsSeq = 0;
  const observationTtlMs = options.observationTtlMs ?? 10_000;
  let dispatchCalls = 0;
  let safetyCalls = 0;
  let resolveSafety: ((v: { allowed: boolean; errorCode?: "unsupported_target" }) => void) | null = null;
  let resolveSafetyEntered!: () => void;
  const safetyEntered = new Promise<void>((r) => {
    resolveSafetyEntered = r;
  });
  let resolveDispatchEntered!: () => void;
  const dispatchEntered = new Promise<void>((r) => {
    resolveDispatchEntered = r;
  });

  const targetStore = new ComputerUseTargetStore();
  const taskAuthority = new ComputerUseTaskAuthority();

  const adapter: ComputerUseDesktopAdapter = {
    listWindows: async () => [WINDOW],
    observe: async (_windowId, ctx) => {
      obsSeq += 1;
      return makeObservation(
        `obs-${obsSeq}`,
        ctx?.generation ?? 1,
        clock,
        observationTtlMs,
        ctx?.requestId
      );
    },
    dispatchInput: async () => {
      dispatchCalls += 1;
      resolveDispatchEntered();
      if (options.onDispatchInput) {
        return options.onDispatchInput();
      }
      return { dispatchedAt: clock };
    },
    verify: async () => true,
    dispose: async () => undefined,
  };

  const safety: ComputerUseSafetyController = {
    preStartCheck: async () => ({ allowed: true }),
    preDispatchCheck: () => {
      safetyCalls += 1;
      resolveSafetyEntered();
      if (!options.deferredSafety) {
        return Promise.resolve({ allowed: true });
      }
      return new Promise((resolve) => {
        resolveSafety = resolve;
      });
    },
  };

  const supervisor = new ComputerUseSupervisor({
    adapter,
    stopController: STOP,
    safety,
    targetStore,
    taskAuthority,
    now: (): number => clock,
    assertAuthority: options.assertAuthority,
  });

  return {
    supervisor,
    targetStore,
    taskAuthority,
    safetyEntered,
    dispatchEntered,
    getClock: () => clock,
    advanceClock: (ms: number): void => {
      clock += ms;
    },
    getDispatchCalls: () => dispatchCalls,
    getSafetyCalls: () => safetyCalls,
    resolveSafety: (v: { allowed: boolean; errorCode?: "unsupported_target" }): void => {
      resolveSafety?.(v);
    },
  };
}

async function startAndObserve(supervisor: ComputerUseSupervisor): Promise<{ session: ComputerUseSessionSummary; obs: ComputerUseObservation; }> {
  const session = await supervisor.startSession({
    targetWindowId: WINDOW.windowId,
    plannerMode: "local_only",
    groundingModelRuntimeId: null,
  });
  const obs = await supervisor.observe(session.sessionId);
  return { session, obs };
}

function clickReq(observationId: string, handle: string): ComputerUseActionRequest {
  return {
    actionKind: "click",
    targetHandle: handle,
    observationId,
    point: { x: 100, y: 200 },
  };
}

describe("R02: contiguous final dispatch guards and state recovery", () => {
  it("pause scheduled across microtasks after safety resolution never slips between final guard and dispatchInput or leaves EXECUTING", async () : Promise<void> => {
    // Sweep microtask offsets 0..4 after resolveSafety: in every offset,
    // either pause happens BEFORE dispatchInput (0 adapter calls, cancelled)
    // OR dispatchInput was already invoked BEFORE pause (1 call, uncertain),
    // and in ALL cases final state is PAUSED — NEVER EXECUTING after return.
    for (let microtaskDelay = 0; microtaskDelay <= 4; microtaskDelay++) {
      const events: string[] = [];
      let resolveSafety!: (v: { allowed: boolean }) => void;
      let markSafetyEntered!: () => void;
      const safetyEntered = new Promise<void>((r) => {
        markSafetyEntered = r;
      });
      const adapter: ComputerUseDesktopAdapter = {
        listWindows: async () => [WINDOW],
        observe: async (_w, ctx) =>
          makeObservation("obs-1", ctx?.generation ?? 1, 10_000, 10_000, ctx?.requestId),
        dispatchInput: async () => {
          events.push("dispatchInput");
          return { dispatchedAt: 10_001 };
        },
        verify: async () => {
          events.push("verify:done");
          return true;
        },
        dispose: async () => undefined,
      };
      const supervisor = new ComputerUseSupervisor({
        adapter,
        stopController: STOP,
        safety: {
          preStartCheck: async (): ReturnType<ComputerUseSafetyController["preStartCheck"]> => ({ allowed: true }),
          preDispatchCheck: (): ReturnType<ComputerUseSafetyController["preDispatchCheck"]> => {
            markSafetyEntered();
            return new Promise((r) => {
              resolveSafety = r;
            });
          },
        },
        now: (): number => 10_000,
      });
      const { session, obs } = await startAndObserve(supervisor);
      const target = supervisor.registerAccessibilityTarget(
        session.sessionId,
        obs.metadata.observationId,
        { x: 100, y: 200 },
        { x: 90, y: 190, width: 20, height: 20 }
      );
      const req = clickReq(obs.metadata.observationId, target.handle);
      supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req) });

      const dispatchP = supervisor.dispatch(session.sessionId, req, "within_task");
      await safetyEntered;

      // Resolve safety, then schedule pause at microtaskDelay hops after resolution.
      resolveSafety({ allowed: true });
      let chain: Promise<unknown> = Promise.resolve();
      for (let i = 0; i < microtaskDelay; i++) {
        chain = chain.then(() => undefined);
      }
      const pauseP = chain.then(async () => {
        events.push("pause:start");
        await supervisor.pauseSession(session.sessionId, "user_request");
        events.push("pause:done");
      });

      const [outcome] = await Promise.all([dispatchP, pauseP]);
      const pauseStartIdx = events.indexOf("pause:start");
      const verifyDoneIdx = events.indexOf("verify:done");
      const dispatchIdx = events.indexOf("dispatchInput");

      // Fundamental R02 invariant: dispatchInput must NEVER start after pause:start!
      if (dispatchIdx !== -1) {
        expect(dispatchIdx, `offset=${microtaskDelay} events=${events.join(",")}`).toBeLessThan(pauseStartIdx);
        if (verifyDoneIdx === -1 || pauseStartIdx < verifyDoneIdx) {
          expect(outcome.outcome, `offset=${microtaskDelay} events=${events.join(",")}`).toBe("uncertain");
        } else {
          expect(["succeeded", "uncertain"]).toContain(outcome.outcome);
        }
      } else {
        expect(outcome.outcome, `offset=${microtaskDelay}`).toBe("cancelled");
      }
      expect(supervisor.getSummary(session.sessionId).state, `offset=${microtaskDelay}`).toBe("PAUSED");
    }
  });

  it("stop scheduled across microtasks after safety resolution never calls dispatchInput after stop completes", async () : Promise<void> => {
    for (let microtaskDelay = 0; microtaskDelay <= 4; microtaskDelay++) {
      const events: string[] = [];
      let resolveSafety!: (v: { allowed: boolean }) => void;
      let markSafetyEntered!: () => void;
      const safetyEntered = new Promise<void>((r) => {
        markSafetyEntered = r;
      });
      const adapter: ComputerUseDesktopAdapter = {
        listWindows: async () => [WINDOW],
        observe: async (_w, ctx) =>
          makeObservation("obs-1", ctx?.generation ?? 1, 10_000, 10_000, ctx?.requestId),
        dispatchInput: async () => {
          events.push("dispatchInput");
          return { dispatchedAt: 10_001 };
        },
        verify: async () => {
          events.push("verify:done");
          return true;
        },
        dispose: async () => undefined,
      };
      const supervisor = new ComputerUseSupervisor({
        adapter,
        stopController: STOP,
        safety: {
          preStartCheck: async (): ReturnType<ComputerUseSafetyController["preStartCheck"]> => ({ allowed: true }),
          preDispatchCheck: (): ReturnType<ComputerUseSafetyController["preDispatchCheck"]> => {
            markSafetyEntered();
            return new Promise((r) => {
              resolveSafety = r;
            });
          },
        },
        now: (): number => 10_000,
      });
      const { session, obs } = await startAndObserve(supervisor);
      const target = supervisor.registerAccessibilityTarget(
        session.sessionId,
        obs.metadata.observationId,
        { x: 100, y: 200 },
        { x: 90, y: 190, width: 20, height: 20 }
      );
      const req = clickReq(obs.metadata.observationId, target.handle);
      supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req) });

      const dispatchP = supervisor.dispatch(session.sessionId, req, "within_task");
      await safetyEntered;

      resolveSafety({ allowed: true });
      let chain: Promise<unknown> = Promise.resolve();
      for (let i = 0; i < microtaskDelay; i++) {
        chain = chain.then(() => undefined);
      }
      const stopP = chain.then(async () => {
        events.push("stop:start");
        await supervisor.stopSession(session.sessionId);
        events.push("stop:done");
      });

      const [outcome] = await Promise.all([dispatchP, stopP]);
      const stopStartIdx = events.indexOf("stop:start");
      const verifyDoneIdx = events.indexOf("verify:done");
      const dispatchIdx = events.indexOf("dispatchInput");

      // Because stop synchronously revokes generation before its first await,
      // dispatchInput must NEVER run after stop:start!
      if (dispatchIdx !== -1) {
        expect(dispatchIdx, `offset=${microtaskDelay} events=${events.join(",")}`).toBeLessThan(stopStartIdx);
        if (verifyDoneIdx === -1 || stopStartIdx < verifyDoneIdx) {
          expect(outcome.outcome, `offset=${microtaskDelay} events=${events.join(",")}`).toBe("uncertain");
        } else {
          expect(["succeeded", "uncertain"]).toContain(outcome.outcome);
        }
      } else {
        expect(outcome.outcome, `offset=${microtaskDelay}`).toBe("cancelled");
      }
      expect(supervisor.getSummary(session.sessionId).state, `offset=${microtaskDelay}`).toBe("STOPPED");
    }
  });

  it("pre-safety guards execute without yielding so pause cannot slip between entry check and AWAITING_AUTHORIZATION", async () => {
    const h = makeHarness({ deferredSafety: true });
    const { session, obs } = await startAndObserve(h.supervisor);
    const target = h.supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs.metadata.observationId,
      { x: 100, y: 200 },
      { x: 90, y: 190, width: 20, height: 20 }
    );
    const req = clickReq(obs.metadata.observationId, target.handle);
    h.supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req) });

    // dispatch() chains onto record.dispatchChain (1 microtask), then MUST run all
    // pre-safety guards synchronously and enter preDispatchCheck in that same turn!
    const dispatchP = h.supervisor.dispatch(session.sessionId, req, "within_task");
    await Promise.resolve();
    await Promise.resolve();
    expect(h.getSafetyCalls()).toBe(1);
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("AWAITING_AUTHORIZATION");

    await h.supervisor.pauseSession(session.sessionId, "user_request");
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("PAUSED");
    h.resolveSafety({ allowed: true });
    const outcome = await dispatchP;
    expect(h.getDispatchCalls()).toBe(0);
    expect(outcome.outcome).toBe("cancelled");
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("PAUSED");
  });

  it("restores READY (never strands AWAITING_AUTHORIZATION) when observation expires during safety check", async () => {
    const h = makeHarness({ initialNow: 10_000, observationTtlMs: 5_000, deferredSafety: true });
    const { session, obs } = await startAndObserve(h.supervisor);
    const target = h.supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs.metadata.observationId,
      { x: 100, y: 200 },
      { x: 90, y: 190, width: 20, height: 20 }
    );
    const req = clickReq(obs.metadata.observationId, target.handle);
    h.supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req) });

    const dispatchP = h.supervisor.dispatch(session.sessionId, req, "within_task");
    await h.safetyEntered;
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("AWAITING_AUTHORIZATION");

    h.advanceClock(6_000);
    h.resolveSafety({ allowed: true });
    const outcome = await dispatchP;

    expect(outcome.outcome).toBe("rejected");
    expect(outcome.errorCode).toBe("target_stale");
    expect(h.getDispatchCalls()).toBe(0);
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("READY");
    await expect(h.supervisor.observe(session.sessionId)).resolves.toBeDefined();
  });

  it("rejects drag and restores READY when destination toHandle expires during safety while source handle is still valid", async () => {
    const h = makeHarness({ initialNow: 10_000, observationTtlMs: 30_000, deferredSafety: true });
    const { session, obs } = await startAndObserve(h.supervisor);
    const dest = h.supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs.metadata.observationId,
      { x: 300, y: 400 },
      { x: 290, y: 390, width: 20, height: 20 }
    );
    h.advanceClock(5_000);
    const source = h.supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs.metadata.observationId,
      { x: 100, y: 200 },
      { x: 90, y: 190, width: 20, height: 20 }
    );
    const dragReq: ComputerUseActionRequest = {
      actionKind: "drag",
      targetHandle: source.handle,
      toHandle: dest.handle,
      observationId: obs.metadata.observationId,
      point: { x: 100, y: 200 },
    };
    h.supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(dragReq) });

    const dispatchP = h.supervisor.dispatch(session.sessionId, dragReq, "within_task");
    await h.safetyEntered;

    // Advance to t=21_000: dest expired at 20_000, source expires at 25_000, obs expires at 40_000.
    h.advanceClock(6_000);
    h.resolveSafety({ allowed: true });
    const outcome = await dispatchP;

    expect(outcome.outcome).toBe("rejected");
    expect(outcome.errorCode).toBe("target_stale");
    expect(h.getDispatchCalls()).toBe(0);
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("READY");
  });

  it("rejects and restores READY when grant expires during safety check", async () => {
    const h = makeHarness({ initialNow: 10_000, observationTtlMs: 60_000, deferredSafety: true });
    const { session, obs } = await startAndObserve(h.supervisor);
    const handle = h.targetStore.create({
      sessionId: session.sessionId,
      generation: session.generation,
      observationId: obs.metadata.observationId,
      capturePoint: { x: 100, y: 200 },
      region: { x: 90, y: 190, width: 20, height: 20 },
      source: "accessibility",
      expiresAt: 70_000,
    });
    const req = clickReq(obs.metadata.observationId, handle);
    h.supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req) });

    const dispatchP = h.supervisor.dispatch(session.sessionId, req, "within_task");
    await h.safetyEntered;
    h.advanceClock(35_000);
    h.resolveSafety({ allowed: true });
    const outcome = await dispatchP;

    expect(outcome.errorCode).toBe("grant_invalid");
    expect(h.getDispatchCalls()).toBe(0);
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("READY");
  });

  it("rejects and restores READY when live input or capture authority is revoked during safety check", async () => {
    let inputAllowed = true;
    const h = makeHarness({
      deferredSafety: true,
      assertAuthority: (cap) => {
        if (cap === "input" && !inputAllowed) {
          throw new ComputerUseError("permission_denied", "Input authority revoked");
        }
      },
    });
    const { session, obs } = await startAndObserve(h.supervisor);
    const target = h.supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs.metadata.observationId,
      { x: 100, y: 200 },
      { x: 90, y: 190, width: 20, height: 20 }
    );
    const req = clickReq(obs.metadata.observationId, target.handle);
    h.supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req) });

    const dispatchP = h.supervisor.dispatch(session.sessionId, req, "within_task");
    await h.safetyEntered;
    inputAllowed = false;
    h.resolveSafety({ allowed: true });
    const outcome = await dispatchP;

    expect(outcome.errorCode).toBe("permission_denied");
    expect(h.getDispatchCalls()).toBe(0);
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("READY");
  });

  it("rejects and restores READY when task approval expires during safety check", async () => {
    const h = makeHarness({ initialNow: 10_000, observationTtlMs: 400_000, deferredSafety: true });
    const { session, obs } = await startAndObserve(h.supervisor);
    const handle = h.targetStore.create({
      sessionId: session.sessionId,
      generation: session.generation,
      observationId: obs.metadata.observationId,
      capturePoint: { x: 100, y: 200 },
      region: { x: 90, y: 190, width: 20, height: 20 },
      source: "accessibility",
      expiresAt: 410_000,
    });
    const req = clickReq(obs.metadata.observationId, handle);
    h.supervisor.approveTask({
      sessionId: session.sessionId,
      actionClasses: ["consequential"],
      now: 10_000,
    });
    h.advanceClock(299_000);

    const dispatchP = h.supervisor.dispatch(session.sessionId, req, "consequential");
    await h.safetyEntered;
    h.advanceClock(2_000);
    h.resolveSafety({ allowed: true });
    const outcome = await dispatchP;

    expect(outcome.errorCode).toBe("permission_denied");
    expect(h.getDispatchCalls()).toBe(0);
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("READY");
  });

  it("preserves STOPPED and cancels when stop happens during safety even if safety rejects", async () => {
    const h = makeHarness({ deferredSafety: true });
    const { session, obs } = await startAndObserve(h.supervisor);
    const target = h.supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs.metadata.observationId,
      { x: 100, y: 200 },
      { x: 90, y: 190, width: 20, height: 20 }
    );
    const req = clickReq(obs.metadata.observationId, target.handle);
    h.supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req) });

    const dispatchP = h.supervisor.dispatch(session.sessionId, req, "within_task");
    await h.safetyEntered;
    await h.supervisor.stopSession(session.sessionId);
    h.resolveSafety({ allowed: false, errorCode: "unsupported_target" });
    const outcome = await dispatchP;

    expect(h.getDispatchCalls()).toBe(0);
    expect(outcome.outcome).toBe("cancelled");
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("STOPPED");
  });

  it("late dispatchInput settling after pause+resume+new-observe never clobbers the new observation", async () => {
    let releaseInput!: (r: { dispatchedAt: number }) => void;
    const h = makeHarness({
      onDispatchInput: () =>
        new Promise<{ dispatchedAt: number }>((resolve) => {
          releaseInput = resolve;
        }),
    });
    const { session, obs: obs1 } = await startAndObserve(h.supervisor);
    const t1 = h.supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs1.metadata.observationId,
      { x: 100, y: 200 },
      { x: 90, y: 190, width: 20, height: 20 }
    );
    const req1 = clickReq(obs1.metadata.observationId, t1.handle);
    h.supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req1) });

    const dispatchP = h.supervisor.dispatch(session.sessionId, req1, "within_task");
    await h.dispatchEntered;
    expect(h.getDispatchCalls()).toBe(1);

    await h.supervisor.pauseSession(session.sessionId, "user_request");
    await h.supervisor.resumeSession(session.sessionId);
    const obs2 = await h.supervisor.observe(session.sessionId);

    releaseInput({ dispatchedAt: 10_005 });
    const outcome = await dispatchP;
    expect(outcome.outcome).toBe("uncertain");
    expect(h.supervisor.getSummary(session.sessionId).state).toBe("READY");

    expect(() =>
      h.supervisor.registerAccessibilityTarget(
        session.sessionId,
        obs2.metadata.observationId,
        { x: 100, y: 200 },
        { x: 90, y: 190, width: 20, height: 20 }
      )
    ).not.toThrow();
  });
});
