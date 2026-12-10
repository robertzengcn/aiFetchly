// test/vitest/main/service/computerUse/ComputerUseR05IdentityAndContract.test.ts
//
// Audit R05 (CU-VISION-01/04–08/12, CU-SESSION-03/06, CU-MAC-02/04):
// - With unique capture IDs, Observe -> Find consumes the named current
//   observation without recapturing (never invalidates handles or returns
//   target_stale), and Verify with a prior observationId checks it without
//   recapturing afresh.
// - Whitespace-only expected_state returns verification: "unknown", never "satisfied".
// - Observation intake correlates sessionId + window + generation + requestId,
//   preserves captureWidthPx/captureHeightPx/executorUnits/downsampling/imageSha256,
//   and enforces canonical rect/bounds limits (w > 0, h > 0, max elements/windows).
// - Outcome intake preserves timestamped uncertainty separately from dispatch,
//   refuses missing native dispatchedAt on dispatched state (never Date.now()),
//   and checks actionId correlation.
// - Contract adapter forwards action context + private target mapping and
//   supplies an effect verifier (satisfied vs unknown/unsatisfied).
// - Supervisor deduplicates caller actionId end-to-end (second call with same
//   actionId is rejected with zero adapter dispatch).
// - Public tools accept published camelCase inputs alongside snake_case and
//   report negotiated capabilities rather than static hardcoded defaults.
import { describe, it, expect } from "vitest";
import {
  executeComputerUseTool,
  type ComputerUseHostToolDeps,
} from "@/service/computerUse/ComputerUseHostTools";
import {
  ComputerUseContractDesktopAdapter,
  normalizeObservation,
  normalizeOutcome,
  type DesktopBackendTransport,
  type DesktopResolvedTargetBinding,
  type WireObservation,
} from "@/service/computerUse/ComputerUseContractDesktopAdapter";
import { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";
import { hashActionRequest } from "@/service/computerUse/ComputerUseActionAuthorization";
import type {
  ComputerUseDesktopAdapter,
  ComputerUseObservation,
  ComputerUseSafetyController,
  ComputerUseStopController,
  ComputerUseWindowInfo,
} from "@/entityTypes/computerUseTypes";

const SESSION = "cus_00000000-0000-4000-8000-000000000001";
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
const SAFETY: ComputerUseSafetyController = {
  preStartCheck: async () => ({ allowed: true }),
  preDispatchCheck: async () => ({ allowed: true }),
};

// A fresh capture timestamp per call: a real backend stamps "now".
function wireObservation(): WireObservation {
  return {
  metadata: {
    id: "obs-1",
    sessionId: SESSION,
    sessionGeneration: 1,
    capturedAt: new Date().toISOString(),
    targetWindowId: "win-1",
    displayConfigurationVersion: "disp-v1",
    executorUnits: "desktop_logical_points",
    captureWidthPx: 1280,
    captureHeightPx: 720,
    plannerMode: "local_only",
    plannerImageAttached: false,
    imageSha256: "a".repeat(64),
    downsampling: { originalWidthPx: 2560, originalHeightPx: 1440, method: "lanczos" },
  },
  state: {
    windows: [
      { id: "win-1", title: "Book1 - Excel", processId: 4321, processName: "EXCEL.EXE", frame: { x: 0, y: 0, w: 1920, h: 1080 } },
    ],
    focusedWindowId: "win-1",
    axTree: {
      elementCount: 1,
      truncated: false,
      // A neutral cell: the activation binds to the exact-request approval below.
      elements: [{ role: "cell", name: "B5", frame: { x: 10, y: 20, w: 80, h: 30 } }],
    },
  },
  };
}

const BASE_WIRE_OBS = wireObservation();

describe("R05: Observe -> Find / Verify with unique capture IDs and whitespace guard", () => {
  it("with unique capture IDs per observe, Observe -> Find -> Verify uses the current observation without recapturing", async () => {
    let obsSeq = 0;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async (_w, ctx): Promise<ComputerUseObservation> => {
        obsSeq += 1;
        return {
          metadata: {
            observationId: `obs-${obsSeq}`,
            generation: ctx?.generation ?? 1,
            requestId: ctx?.requestId,
            capturedAt: Date.now(),
            targetWindowId: WINDOW.windowId,
            foregroundWindowId: WINDOW.windowId,
            targetBounds: WINDOW.bounds,
            displayConfigurationKey: "disp-1",
            expiresAt: Date.now() + 10_000,
            executorUnits: "desktop_logical_points",
            captureWidthPx: 1280,
            captureHeightPx: 720,
          },
          structuredText: 'pane "Sheet1"\nbutton "Save"\ncell "B5" = 42',
          elements: [
            { elementId: "e1", role: "button", name: "Save", bounds: { x: 100, y: 200, width: 80, height: 30 } },
          ],
        };
      },
      dispatchInput: async () => ({ dispatchedAt: Date.now() }),
      verify: async () => true,
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: STOP, safety: SAFETY });
    const session = await supervisor.startSession(
      { targetWindowId: WINDOW.windowId, plannerMode: "local_only", groundingModelRuntimeId: null },
      SESSION
    );

    const deps: ComputerUseHostToolDeps = {
      capabilities: () => ({
        available: true,
        supportedActions: ["click"],
        grounder: { state: "not_installed", provider: "none" },
        plannerMode: "local_only",
        displaySupport: { multiMonitor: false, mixedDpi: false },
      }),
      startSession: async () => session,
      stopSession: (id) => supervisor.stopSession(id),
      pauseSession: (id) => supervisor.pauseSession(id, "handoff"),
      resumeSession: (id) => supervisor.resumeSession(id),
      observe: (id) => supervisor.observe(id),
      currentObservation: (id) => supervisor.getCurrentObservation(id),
      registerAccessibilityTarget: (id, obsId, pt, rect) =>
        supervisor.registerAccessibilityTarget(id, obsId, pt, rect),
      dispatch: (id, req, cls) => supervisor.dispatch(id, req, cls),
      permissions: () => ({ capture: true, input: true, debug: false, remoteImage: false }),
    };

    // 1. Observe produces obs-1 (1 capture call) and reports actual executorUnits.
    const observed = await executeComputerUseTool("computer_observe", { session_id: SESSION }, deps);
    expect(observed.observationId).toBe("obs-1");
    expect(observed.executorUnits).toBe("desktop_logical_points");
    expect(obsSeq).toBe(1);

    // 2. Find with obs-1 consumes current observation WITHOUT recapturing!
    const found = await executeComputerUseTool(
      "computer_find",
      { session_id: SESSION, observation_id: "obs-1", target_description: "Save" },
      deps
    );
    expect(found.error).toBeUndefined();
    expect(found.targetHandle).toBeTypeOf("string");
    expect(found.groundingSource).toBe("accessibility");
    expect(obsSeq).toBe(1);

    // 3. Verify with explicit observation_id "obs-1" verifies against obs-1 WITHOUT recapturing!
    const verified = await executeComputerUseTool(
      "computer_verify",
      { session_id: SESSION, observation_id: "obs-1", expected_state: "B5" },
      deps
    );
    expect(verified.verification).toBe("satisfied");
    expect(verified.observationId).toBe("obs-1");
    expect(obsSeq).toBe(1);

    // 4. Whitespace-only expected_state returns "unknown", NEVER "satisfied"!
    const blank = await executeComputerUseTool(
      "computer_verify",
      { session_id: SESSION, observation_id: "obs-1", expected_state: "   \t\n  " },
      deps
    );
    expect(blank.verification).toBe("unknown");

    // 5. Published camelCase inputs work seamlessly (public-tools-v1.schema.json alignment).
    const camelFind = await executeComputerUseTool(
      "computer_find",
      { sessionId: SESSION, observationId: "obs-1", targetDescription: "Save" },
      deps
    );
    expect(camelFind.targetHandle).toBeTypeOf("string");
    expect(obsSeq).toBe(1);
  });
});

describe("R05: observation schema/correlation, outcome uncertainty, native timestamps, and verifier", () => {
  it("preserves capture dimensions, downsampling, executorUnits, and rejects sessionId mismatch or non-positive rect", () => {
    const normalized = normalizeObservation(BASE_WIRE_OBS, {
      expectedWindowId: "win-1",
      expectedSessionId: SESSION,
      expectedGeneration: 1,
      requestId: "req-1",
    });
    expect(normalized.metadata.executorUnits).toBe("desktop_logical_points");
    expect(normalized.metadata.captureWidthPx).toBe(1280);
    expect(normalized.metadata.captureHeightPx).toBe(720);
    expect(normalized.metadata.downsampling).toEqual({
      originalWidthPx: 2560,
      originalHeightPx: 1440,
      method: "lanczos",
    });
    expect(normalized.metadata.imageSha256).toBe("a".repeat(64));

    // Session ID mismatch must be rejected as target_stale!
    expect(() =>
      normalizeObservation(BASE_WIRE_OBS, {
        expectedWindowId: "win-1",
        expectedSessionId: "cus_other",
        expectedGeneration: 1,
      })
    ).toThrow(/session/i);

    // Zero-width window/AX frame violates observation-v1 exclusiveMinimum: 0!
    const zeroRect = {
      ...BASE_WIRE_OBS,
      state: {
        ...BASE_WIRE_OBS.state,
        axTree: {
          elementCount: 1,
          truncated: false,
          elements: [{ role: "button", name: "Bad", frame: { x: 0, y: 0, w: 0, h: 10 } }],
        },
      },
    };
    expect(() => normalizeObservation(zeroRect, { expectedWindowId: "win-1" })).toThrow(/contract/i);
  });

  it("refuses dispatched without native dispatchedAt and preserves timestamped uncertainty separately from dispatch", () => {
    // Dispatched without dispatchedAt MUST NOT fabricate Date.now().
    expect(() =>
      normalizeOutcome({ actionId: "act-1", state: "dispatched", verification: "unknown" })
    ).toThrow(/dispatchedAt/i);

    // Timestamped uncertainty stays uncertain (never flattened into normal dispatch).
    const uncertain = normalizeOutcome({
      actionId: "act-1",
      state: "uncertain",
      verification: "unknown",
      dispatchedAt: "2026-09-27T10:00:02.500Z",
    });
    expect(uncertain).toMatchObject({
      dispatchedAt: Date.parse("2026-09-27T10:00:02.500Z"),
      uncertain: true,
    });

    // Action ID mismatch is rejected.
    expect(() =>
      normalizeOutcome(
        { actionId: "act-wrong", state: "dispatched", verification: "satisfied", dispatchedAt: "2026-09-27T10:00:02.500Z" },
        "act-expected"
      )
    ).toThrow(/actionId/i);
  });

  it("contract adapter forwards action context + private target mapping, preserves uncertainty, and supplies an effect verifier", async () : Promise<void> => {
    const dispatchedContexts: unknown[] = [];
    let nextWireOutcome: Record<string, unknown> = {
      actionId: "act-uncertain",
      state: "uncertain",
      verification: "unknown",
      dispatchedAt: "2026-09-27T10:00:02.500Z",
    };
    const transport: DesktopBackendTransport = {
      capabilities: async () => ({
        backendVersion: "0.1.0",
        protocolVersion: "2025-06-18",
        contractVersion: 1,
        supportedActions: ["click"],
      }),
      listWindows: async () => BASE_WIRE_OBS.state.windows,
      observe: async (req) => {
        const fresh = wireObservation();
        return {
          ...fresh,
          metadata: {
            ...fresh.metadata,
            id: `obs-${req.requestId}`,
            sessionId: req.sessionId ?? SESSION,
            sessionGeneration: req.sessionGeneration ?? 1,
            requestId: req.requestId,
          },
        };
      },
      dispatch: async (_action, ctx) => {
        dispatchedContexts.push(ctx);
        return nextWireOutcome as never;
      },
      dispose: async () => undefined,
    };

    const adapter = new ComputerUseContractDesktopAdapter(transport, {
      resolveTarget: (handle): DesktopResolvedTargetBinding | null =>
        handle === "tgt-1"
          ? { capturePoint: { x: 50, y: 35 }, region: { x: 10, y: 20, width: 80, height: 30 }, observationId: "obs-1" }
          : null,
    });
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: STOP, safety: SAFETY });
    const session = await supervisor.startSession(
      { targetWindowId: "win-1", plannerMode: "local_only", groundingModelRuntimeId: null },
      SESSION
    );
    const obs1 = await supervisor.observe(session.sessionId);
    const t1 = supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs1.metadata.observationId,
      { x: 50, y: 35 },
      { x: 10, y: 20, width: 80, height: 30 }
    );
    const req1 = { actionKind: "click" as const, targetHandle: t1.handle, observationId: obs1.metadata.observationId };
    supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req1) });

    // 1. Timestamped uncertain wire outcome MUST yield supervisor outcome "uncertain" with native dispatchedAt!
    const out1 = await supervisor.dispatch(session.sessionId, { ...req1, actionId: "act-uncertain" }, "within_task");
    expect(out1.outcome).toBe("uncertain");
    expect(out1.actionId).toBe("act-uncertain");
    expect(out1.dispatchedAt).toBe(Date.parse("2026-09-27T10:00:02.500Z"));
    expect(dispatchedContexts[0]).toMatchObject({
      sessionId: SESSION,
      sessionGeneration: 1,
      actionId: "act-uncertain",
    });

    // 2. Duplicate caller actionId is deduplicated by the supervisor with ZERO adapter calls!
    const obs2 = await supervisor.observe(session.sessionId);
    const t2 = supervisor.registerAccessibilityTarget(
      session.sessionId,
      obs2.metadata.observationId,
      { x: 50, y: 35 },
      { x: 10, y: 20, width: 80, height: 30 }
    );
    const dupReq = {
      actionKind: "click" as const,
      targetHandle: t2.handle,
      observationId: obs2.metadata.observationId,
      actionId: "act-uncertain",
    };
    supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(dupReq) });
    const dupOut = await supervisor.dispatch(session.sessionId, dupReq, "within_task");
    expect(dupOut.outcome).toBe("rejected");
    expect(dupOut.errorCode).toBe("grant_invalid");
    expect(dispatchedContexts).toHaveLength(1);

    // 3. Verified wire outcome (state: "dispatched", verification: "satisfied", postObservationId)
    //    passes the production adapter's effect verifier and reports "succeeded"!
    nextWireOutcome = {
      actionId: "act-verified",
      state: "dispatched",
      verification: "satisfied",
      postObservationId: "obs-post",
      dispatchedAt: "2026-09-27T10:00:05.000Z",
    };
    const req3 = {
      actionKind: "click" as const,
      targetHandle: t2.handle,
      observationId: obs2.metadata.observationId,
      actionId: "act-verified",
    };
    supervisor.approveTask({ sessionId: session.sessionId, requestHash: hashActionRequest(req3) });
    const out3 = await supervisor.dispatch(session.sessionId, req3, "within_task");
    expect(out3.outcome).toBe("succeeded");
    expect(out3.actionId).toBe("act-verified");
    expect(out3.verification).toEqual({ verified: true });
    await supervisor.stopSession(session.sessionId);
  });
});
