// Audit B01/B02/B03 (design §§4.2, 9–10, 14.3; CU-SESSION-02–06/08/13,
// CU-VISION-04–05, CU-PERM-03–07):
//  B01 — one teardown per session, late callbacks guarded by ownership,
//        possible-dispatch evidence preserved, deadline-bound unregister,
//        held-input release before disposal;
//  B02 — observation correlation context, wrong-window rejection, retryable
//        recovery instead of a wedged OBSERVING state;
//  B03 — pointer actions are never within_task by default; class and target
//        semantics bind to the current observation + explicit scoped approval,
//        and are revalidated immediately before dispatch.
import { describe, it, expect } from "vitest";
import { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";
import { hashActionRequest } from "@/service/computerUse/ComputerUseActionAuthorization";
import { classifyActionClass } from "@/service/computerUse/ComputerUseActionClassifier";
import {
  ComputerUseError,
  type ComputerUseDesktopAdapter,
  type ComputerUseObservation,
  type ComputerUseResolvedTarget,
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

function observation(
  generation: number,
  overrides: Partial<ComputerUseObservation["metadata"]> = {},
  elements: ComputerUseObservation["elements"] = []
): ComputerUseObservation {
  return {
    metadata: {
      observationId: `obs-${generation}`,
      generation,
      capturedAt: Date.now(),
      targetWindowId: "win-1",
      foregroundWindowId: "win-1",
      targetBounds: WINDOW.bounds,
      displayConfigurationKey: "display-1",
      expiresAt: Date.now() + 10_000,
      ...overrides,
    },
    structuredText: "sheet: Sheet1",
    elements,
  };
}

interface AdapterCounters {
  dispose: number;
  releaseHeldInput: number;
  dispatch: number;
  unregister: number;
}

function stopController(options: { hangUnregister?: boolean } = {}): { controller: ComputerUseStopController; counters: { unregister: number; }; } {
  const counters = { unregister: 0 };
  const controller: ComputerUseStopController = {
    register: async () => "Ctrl+Alt+Shift+S",
    unregister: async () => {
      counters.unregister++;
      if (options.hangUnregister) {
        return new Promise<void>(() => undefined); // never resolves
      }
    },
    triggerStop: () => undefined,
  };
  return { controller, counters };
}

const safetyAllow: ComputerUseSafetyController = {
  preStartCheck: async () => ({ allowed: true }),
  preDispatchCheck: async () => ({ allowed: true }),
};

async function started(supervisor: ComputerUseSupervisor): Promise<{ session: ComputerUseSessionSummary; obs: ComputerUseObservation; }> {
  const session = await supervisor.startSession({
    targetWindowId: "win-1",
    plannerMode: "local_only",
    groundingModelRuntimeId: null,
  });
  const obs = await supervisor.observe(session.sessionId);
  return { session, obs };
}

function registerTarget(supervisor: ComputerUseSupervisor, session: { sessionId: string }, obs: ComputerUseObservation): ComputerUseResolvedTarget {
  return supervisor.registerAccessibilityTarget(
    session.sessionId,
    obs.metadata.observationId,
    { x: 100, y: 200 },
    { x: 90, y: 190, width: 20, height: 20 }
  );
}

const click = (obs: ComputerUseObservation, handle: string) : { actionKind: "click"; targetHandle: string; observationId: string; point: { x: number; y: number; }; } => ({
  actionKind: "click" as const,
  targetHandle: handle,
  observationId: obs.metadata.observationId,
  point: { x: 100, y: 200 },
});

/* --------------------------------- B01 --------------------------------- */

describe("B01: one teardown per session", () => {
  it("a second Stop while disposal is pending shares the teardown (dispose once)", async () => {
    const counters: AdapterCounters = { dispose: 0, releaseHeldInput: 0, dispatch: 0, unregister: 0 };
    let releaseDispose!: () => void;
    const disposeGate = new Promise<void>((resolve) => {
      releaseDispose = resolve;
    });
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => {
        counters.dispose++;
        await disposeGate;
      },
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const { session } = await started(supervisor);
    const first = supervisor.stopSession(session.sessionId);
    const second = supervisor.stopSession(session.sessionId);
    releaseDispose();
    const [a, b] = await Promise.all([first, second]);
    expect(counters.dispose).toBe(1);
    expect(a.state).toBe("STOPPED");
    expect(b.state).toBe("STOPPED");
    // A third call after STOPPED is still a no-op.
    await supervisor.stopSession(session.sessionId);
    expect(counters.dispose).toBe(1);
  });

  it("held input is released before the adapter is disposed", async () => {
    const order: string[] = [];
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      releaseHeldInput: async () => {
        order.push("releaseHeldInput");
      },
      dispose: async () => {
        order.push("dispose");
      },
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const { session } = await started(supervisor);
    await supervisor.stopSession(session.sessionId);
    expect(order).toEqual(["releaseHeldInput", "dispose"]);
  });

  it("a hung hotkey unregister cannot stall Stop past its deadline; the lease is released", async () => {
    const hotkey = stopController({ hangUnregister: true });
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: hotkey.controller, safety: safetyAllow });
    const { session } = await started(supervisor);
    const startedAt = Date.now();
    const summary = await supervisor.stopSession(session.sessionId);
    expect(summary.state).toBe("STOPPED");
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(hotkey.counters.unregister).toBe(1);
    // A new session can start after the teardown.
    const next = await supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: null });
    expect(next.state).toBe("READY");
    await supervisor.stopSession(next.sessionId);
  });
});

describe("B01: late callbacks are guarded by ownership", () => {
  it("an input rejection arriving after Stop never revives the session as PAUSED", async () => {
    let rejectInput!: (error: Error) => void;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async () =>
        new Promise<{ dispatchedAt: number }>((_resolve, reject) => {
          rejectInput = reject;
        }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const { session, obs } = await started(supervisor);
    const target = registerTarget(supervisor, session, obs);
    await supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(click(obs, target.handle)) });
    const pending = supervisor.dispatch(session.sessionId, click(obs, target.handle), "within_task");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await supervisor.stopSession(session.sessionId);
    rejectInput(new Error("adapter gone"));
    const outcome = await pending;
    expect(outcome.outcome).toBe("uncertain");
    expect(supervisor.getSummary(session.sessionId).state).toBe("STOPPED");
  });

  it("a dispatched action revoked late is uncertain with its dispatch timestamp, never 'cancelled'", async () => {
    const dispatchedAt = 1_700_000_000_000;
    let finishInput!: (value: { dispatchedAt: number }) => void;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async () =>
        new Promise<{ dispatchedAt: number }>((resolve) => {
          finishInput = resolve;
        }),
      verify: async () => true,
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const { session, obs } = await started(supervisor);
    const target = registerTarget(supervisor, session, obs);
    await supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(click(obs, target.handle)) });
    const pending = supervisor.dispatch(session.sessionId, click(obs, target.handle), "within_task");
    await new Promise((resolve) => setTimeout(resolve, 0));
    await supervisor.stopSession(session.sessionId);
    finishInput({ dispatchedAt });
    const outcome = await pending;
    expect(outcome.outcome).toBe("uncertain");
    expect(outcome.dispatchedAt).toBe(dispatchedAt);
    expect(outcome.errorCode).toBe("execution_uncertain");
  });
});

describe("T01b: a drag validates both endpoints", () => {
  function dragAdapter(counters: { dispatch: number }, seen?: Array<{ toHandle?: string }>): ComputerUseDesktopAdapter {
    return {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async (action): Promise<{ dispatchedAt: number }> => {
        counters.dispatch++;
        seen?.push(action);
        return { dispatchedAt: Date.now() };
      },
      verify: async () => true,
      dispose: async () => undefined,
    };
  }

  it("dispatches when source and destination come from the same observation", async () => {
    const counters = { dispatch: 0 };
    const seen: Array<{ toHandle?: string }> = [];
    const supervisor = new ComputerUseSupervisor({ adapter: dragAdapter(counters, seen), stopController: stopController().controller, safety: safetyAllow });
    const { session, obs } = await started(supervisor);
    const source = registerTarget(supervisor, session, obs);
    const destination = supervisor.registerAccessibilityTarget(
      session.sessionId, obs.metadata.observationId, { x: 300, y: 400 }, { x: 290, y: 390, width: 20, height: 20 }
    );
    await supervisor.approveTask({ sessionId: session.sessionId, actionClasses: ["confirmation_required"] });
    const outcome = await supervisor.dispatch(session.sessionId, { actionKind: "drag", targetHandle: source.handle, toHandle: destination.handle, observationId: obs.metadata.observationId }, "within_task");
    expect(counters.dispatch).toBe(1);
    expect(seen[0]?.toHandle).toBe(destination.handle);
    expect(outcome.outcome).toBe("succeeded");
    await supervisor.stopSession(session.sessionId);
  });

  it("rejects a missing destination and a destination from another observation", async () => {
    const counters = { dispatch: 0 };
    const supervisor = new ComputerUseSupervisor({ adapter: dragAdapter(counters), stopController: stopController().controller, safety: safetyAllow });
    const { session, obs } = await started(supervisor);
    const source = registerTarget(supervisor, session, obs);
    await supervisor.approveTask({ sessionId: session.sessionId, actionClasses: ["confirmation_required"] });
    const missing = await supervisor.dispatch(session.sessionId, { actionKind: "drag", targetHandle: source.handle, observationId: obs.metadata.observationId }, "within_task");
    expect(missing.outcome).toBe("failed");
    expect(missing.errorCode).toBe("coordinates_invalid");

    // A destination minted from a NEWER observation than the request names.
    const newer = await supervisor.observe(session.sessionId);
    const foreign = supervisor.registerAccessibilityTarget(session.sessionId, newer.metadata.observationId, { x: 300, y: 400 }, { x: 290, y: 390, width: 20, height: 20 });
    const stale = await supervisor.dispatch(session.sessionId, { actionKind: "drag", targetHandle: source.handle, toHandle: foreign.handle, observationId: obs.metadata.observationId }, "within_task");
    expect(stale.outcome).toBe("failed");
    expect(counters.dispatch).toBe(0);
    await supervisor.stopSession(session.sessionId);
  });
});

describe("T06/D07: vision resources are leased for the session's lifetime", () => {
  function visionHarness(acquire: (input: { sessionId: string; modelRuntimeId: string }) => Promise<{ modelVersion: string; runtimeId: string; runtimeVersion: string } | null>): { supervisor: ComputerUseSupervisor; released: string[]; acquired: string[]; } {
    const released: string[] = [];
    const acquired: string[] = [];
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({
      adapter,
      stopController: stopController().controller,
      safety: safetyAllow,
      visionLeases: {
        acquire: async (input): Promise<{ modelVersion: string; runtimeId: string; runtimeVersion: string } | null> => {
          acquired.push(input.modelRuntimeId);
          return acquire(input);
        },
        release: (sessionId): void => {
          released.push(sessionId);
        },
      },
    });
    return { supervisor, released, acquired };
  }

  it("acquires the selected model + runtime on start and releases them on stop", async () => {
    const env = visionHarness(async () => ({ modelVersion: "0.9.0", runtimeId: "grounding-onnxruntime", runtimeVersion: "1.2.0" }));
    const session = await env.supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: "grounding-model-gui-actor-2b-int4" });
    expect(env.acquired).toEqual(["grounding-model-gui-actor-2b-int4"]);
    expect(session.state).toBe("READY");
    await env.supervisor.stopSession(session.sessionId);
    expect(env.released).toEqual([session.sessionId]);
  });

  it("a selected model that cannot be leased fails the start model_not_ready and frees the desktop", async () => {
    let available = false;
    const env = visionHarness(async () => (available ? { modelVersion: "0.9.0", runtimeId: "grounding-onnxruntime", runtimeVersion: "1.2.0" } : null));
    await expect(
      env.supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: "grounding-model-gui-actor-2b-int4" })
    ).rejects.toMatchObject({ code: "model_not_ready" });
    // Nothing is leased or left behind: the desktop and hotkey are free again.
    expect(env.released).toEqual([]);
    available = true;
    const session = await env.supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: "grounding-model-gui-actor-2b-int4" });
    expect(session.state).toBe("READY");
    await env.supervisor.stopSession(session.sessionId);
  });

  it("no model selected → no lease is taken (local-only text sessions carry no vision resource)", async () => {
    const env = visionHarness(async () => null);
    const session = await env.supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: null });
    expect(env.acquired).toEqual([]);
    expect(session.state).toBe("READY");
    await env.supervisor.stopSession(session.sessionId);
    expect(env.released).toEqual([]);
  });
});

describe("T05: changing the planner mode takes effect by the next observation", () => {
  it("disabling the visual planner revokes the generation, clears evidence and requires a fresh observation", async () => {
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const session = await supervisor.startSession({ targetWindowId: "win-1", plannerMode: "visual", groundingModelRuntimeId: null });
    const before = await supervisor.observe(session.sessionId);
    const target = registerTarget(supervisor, session, before);
    expect(session.state).toBe("READY");

    const summary = supervisor.setPlannerMode(session.sessionId, "local_only");
    expect(summary.generation).toBeGreaterThan(session.generation);
    expect(summary.state).toBe("READY");
    // The previous observation and its handles are dead: a dispatch on them is rejected.
    const stale = await supervisor.dispatch(session.sessionId, click(before, target.handle), "within_task");
    // Refused at the revoked generation before any authorization or input.
    expect(["failed", "rejected"]).toContain(stale.outcome);
    expect(["target_stale", "session_invalid"]).toContain(stale.errorCode);
    await supervisor.stopSession(session.sessionId);
  });

  it("is a no-op for the same mode and refused for stopped sessions", async () => {
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1),
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const session = await supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: null });
    expect(supervisor.setPlannerMode(session.sessionId, "local_only").generation).toBe(session.generation);
    await supervisor.stopSession(session.sessionId);
    expect(() => supervisor.setPlannerMode(session.sessionId, "visual")).toThrow(ComputerUseError);
  });
});

/* --------------------------------- B02 --------------------------------- */

describe("B02: observation correlation", () => {
  it("the adapter receives session, generation and request identity", async () => {
    const contexts: unknown[] = [];
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async (_windowId, context) => {
        contexts.push(context);
        return observation(1);
      },
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const { session } = await started(supervisor);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]).toMatchObject({ sessionId: session.sessionId, generation: 1 });
    expect(typeof (contexts[0] as { requestId: string }).requestId).toBe("string");
    await supervisor.stopSession(session.sessionId);
  });

  it("a stale reply while the call still owns the session recovers to READY and is retryable", async () => {
    let call = 0;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => {
        call++;
        // First reply carries a foreign generation (adapter cache), second is fresh.
        return observation(call === 1 ? 7 : 1);
      },
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const session = await supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: null });
    await expect(supervisor.observe(session.sessionId)).rejects.toThrow(ComputerUseError);
    expect(supervisor.getSummary(session.sessionId).state).toBe("READY");
    const fresh = await supervisor.observe(session.sessionId);
    expect(fresh.metadata.generation).toBe(1);
    await supervisor.stopSession(session.sessionId);
  });

  it("a same-generation reply naming another window is rejected, never accepted", async () => {
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1, { targetWindowId: "win-other" }),
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const session = await supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: null });
    await expect(supervisor.observe(session.sessionId)).rejects.toThrow(/different target window/);
    expect(supervisor.getSummary(session.sessionId).state).toBe("READY");
    await supervisor.stopSession(session.sessionId);
  });

  it("a stale reply after Stop is discarded without touching the STOPPED state", async () => {
    let reply!: (value: ComputerUseObservation) => void;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () =>
        new Promise<ComputerUseObservation>((resolve) => {
          reply = resolve;
        }),
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    const session = await supervisor.startSession({ targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: null });
    const pending = supervisor.observe(session.sessionId);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await supervisor.stopSession(session.sessionId);
    reply(observation(1));
    await expect(pending).rejects.toThrow(ComputerUseError);
    expect(supervisor.getSummary(session.sessionId).state).toBe("STOPPED");
  });
});

/* --------------------------------- B03 --------------------------------- */

describe("B03: the action classifier binds pointer actions to trusted context", () => {
  const clickRequest = { actionKind: "click" as const, targetHandle: "h", observationId: "obs-1" };

  it("the reproduced defect: a click is not within_task by default", () => {
    expect(classifyActionClass(clickRequest)).toBe("confirmation_required");
    expect(classifyActionClass({ ...clickRequest, actionKind: "right_click" })).toBe("confirmation_required");
    expect(classifyActionClass({ ...clickRequest, actionKind: "double_click" })).toBe("confirmation_required");
  });

  it("an exact scoped approval binds a click to the task", () => {
    expect(classifyActionClass(clickRequest, { exactApproval: true })).toBe("within_task");
  });

  it("a destructive control under the point is consequential even with an exact approval", () => {
    for (const name of ["Save", "Save As", "Share", "Delete", "Remove Duplicates", "Overwrite", "保存", "删除重复项"]) {
      expect(
        classifyActionClass(clickRequest, {
          exactApproval: true,
          element: { role: "button", name },
        })
      ).toBe("consequential");
    }
  });

  it("non-activating pointer gestures and keyboard/text rules are unchanged", () => {
    expect(classifyActionClass({ ...clickRequest, actionKind: "move_pointer" })).toBe("within_task");
    expect(classifyActionClass({ ...clickRequest, actionKind: "scroll" })).toBe("within_task");
    expect(classifyActionClass({ ...clickRequest, actionKind: "drag" })).toBe("confirmation_required");
    expect(classifyActionClass({ ...clickRequest, actionKind: "hotkey", key: "s", modifiers: ["Ctrl"] })).toBe("consequential");
  });
});

describe("B03: the supervisor revalidates immediately before dispatch", () => {
  function withElements(elements: ComputerUseObservation["elements"]): { supervisor: ComputerUseSupervisor; counters: AdapterCounters; } {
    const counters: AdapterCounters = { dispose: 0, releaseHeldInput: 0, dispatch: 0, unregister: 0 };
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => observation(1, {}, elements),
      dispatchInput: async () => {
        counters.dispatch++;
        return { dispatchedAt: Date.now() };
      },
      verify: async () => true,
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stopController().controller, safety: safetyAllow });
    return { supervisor, counters };
  }

  it("a click labelled within_task without any approval never reaches the adapter", async () => {
    const { supervisor, counters } = withElements([]);
    const { session, obs } = await started(supervisor);
    const target = registerTarget(supervisor, session, obs);
    const outcome = await supervisor.dispatch(session.sessionId, click(obs, target.handle), "within_task");
    expect(outcome.outcome).toBe("failed");
    expect(outcome.errorCode).toBe("permission_denied");
    expect(counters.dispatch).toBe(0);
    await supervisor.stopSession(session.sessionId);
  });

  it("an approved click whose target is a Save control is escalated and rejected", async () => {
    const { supervisor, counters } = withElements([
      { elementId: "e-save", role: "button", name: "Save", bounds: { x: 90, y: 190, width: 20, height: 20 } },
    ]);
    const { session, obs } = await started(supervisor);
    const target = registerTarget(supervisor, session, obs);
    const request = click(obs, target.handle);
    await supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(request) });
    const outcome = await supervisor.dispatch(session.sessionId, request, "within_task");
    expect(outcome.outcome).toBe("rejected");
    expect(outcome.errorCode).toBe("permission_denied");
    expect(counters.dispatch).toBe(0);
    await supervisor.stopSession(session.sessionId);
  });

  it("an approved click on a benign control dispatches", async () => {
    const { supervisor, counters } = withElements([
      { elementId: "e-cell", role: "data item", name: "Cell B5", bounds: { x: 90, y: 190, width: 20, height: 20 } },
    ]);
    const { session, obs } = await started(supervisor);
    const target = registerTarget(supervisor, session, obs);
    const request = click(obs, target.handle);
    await supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(request) });
    const outcome = await supervisor.dispatch(session.sessionId, request, "within_task");
    expect(counters.dispatch).toBe(1);
    expect(outcome.outcome).toBe("succeeded");
    await supervisor.stopSession(session.sessionId);
  });
});
