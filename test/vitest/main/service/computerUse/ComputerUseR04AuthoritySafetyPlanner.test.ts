// test/vitest/main/service/computerUse/ComputerUseR04AuthoritySafetyPlanner.test.ts
//
// Audit R04 (CU-SESSION-01/04–06/08–13, CU-PLAN-01–08, CU-PERM-01–07):
// - Live capture check enforced across start, observe, find, verify, resume, and act follow-up.
// - Public computer_act NEVER self-mints confirmation grants.
// - Host-owned session authority binds conversation owner, trusted user window
//   selection, and user handoff confirmation.
// - Safety service validates BOTH drag ends, focused window for pointer input,
//   and native hit-ownership (window_at_point) on source and destination.
// - Planner mode applies across PAUSED/HANDOFF/OBSERVING (revoking in-flight
//   captures and persisting across Resume), and per-attachment consent/suppression
//   governs actual image attachment metadata.
import { describe, it, expect } from "vitest";
import {
  executeComputerUseTool,
  type ComputerUseHostToolDeps,
} from "@/service/computerUse/ComputerUseHostTools";
import {
  ComputerUseSafetyService,
  type ComputerUseSafetyProviders,
} from "@/service/computerUse/ComputerUseSafetyService";
import { ComputerUseElevationService } from "@/service/computerUse/ComputerUseElevationService";
import { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";
import {
  createComputerUseSessionAuthority,
  evaluateObservationAttachment,
} from "@/service/computerUse/ComputerUseSessionAuthority";
import { VISUAL_PLANNER_POLICY_REVISION } from "@/service/computerUse/ComputerUsePlannerConsent";
import {
  DEFAULT_COMPUTER_USE_SETTINGS,
  type ComputerUseDesktopAdapter,
  type ComputerUseObservation,
  type ComputerUseResolvedTarget,
  type ComputerUseSafetyController,
  type ComputerUseStopController,
  type ComputerUseWindowInfo,
} from "@/entityTypes/computerUseTypes";

const SESSION = "cus_00000000-0000-4000-8000-000000000001";
const WINDOW: ComputerUseWindowInfo = {
  windowId: "win-1",
  title: "Book1 - Excel",
  processName: "EXCEL.EXE",
  processId: 4321,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
};

function obs(overrides: Partial<ComputerUseObservation> = {}): ComputerUseObservation {
  return {
    metadata: {
      observationId: "obs-1",
      generation: 1,
      capturedAt: Date.now(),
      targetWindowId: "win-1",
      foregroundWindowId: "win-1",
      targetBounds: WINDOW.bounds,
      displayConfigurationKey: "display-1",
      expiresAt: Date.now() + 10_000,
    },
    structuredText: 'pane "Sheet1"\nbutton "Save"\ncell "B5" = 42',
    elements: [
      { elementId: "e1", role: "button", name: "Save", bounds: { x: 100, y: 200, width: 80, height: 30 } },
    ],
    ...overrides,
  };
}

function makeDeps(overrides: Partial<ComputerUseHostToolDeps> = {}): { deps: ComputerUseHostToolDeps; calls: Record<string, unknown[][]>; } {
  const calls: Record<string, unknown[][]> = {};
  const record = (name: string, ...args: unknown[]) : number => (calls[name] ??= []).push(args);
  const base: ComputerUseHostToolDeps = {
    capabilities: () => ({
      available: true,
      supportedActions: ["click", "type", "scroll", "move", "drag", "keys"],
      grounder: { state: "not_installed", provider: "none" },
      plannerMode: "local_only",
      displaySupport: { multiMonitor: false, mixedDpi: false },
    }),
    startSession: async (input) => {
      record("startSession", input);
      return {
        sessionId: SESSION,
        state: "READY",
        generation: 1,
        targetWindow: WINDOW,
        plannerMode: "visual",
        groundingModelRuntimeId: null,
        startedAt: 1,
        updatedAt: 1,
        stopHotkey: "Ctrl+Alt+Shift+S",
      };
    },
    stopSession: async (id) => {
      record("stopSession", id);
      return { sessionId: id, state: "STOPPED" } as never;
    },
    pauseSession: async (id, reason) => {
      record("pauseSession", id, reason);
      return { sessionId: id, state: "HANDOFF" } as never;
    },
    resumeSession: async (id) => {
      record("resumeSession", id);
      return { sessionId: id, state: "READY" } as never;
    },
    observe: async (id) => {
      record("observe", id);
      return obs();
    },
    registerAccessibilityTarget: () => ({ handle: "tgt-1" }),
    dispatch: async (id, req, cls) => {
      record("dispatch", id, req, cls);
      return { actionId: "act-1", generation: 1, dispatchedAt: 1, outcome: "succeeded", verification: { verified: true } };
    },
    approveTask: (input) => record("approveTask", input),
    permissions: () => ({ capture: true, input: true, debug: false, remoteImage: false }),
    ...overrides,
  };
  return { deps: base, calls };
}

describe("R04: public tool authority, live capture checks, and no self-minted grants", () => {
  it("enforces live capture permission on start, verify, resume, and act follow-up capture", async () => {
    const off = makeDeps({ permissions: () => ({ capture: false, input: false, debug: false, remoteImage: false }) });

    const startRes = await executeComputerUseTool("computer_start_session", { target_window_id: "win-1" }, off.deps);
    expect(startRes.error).toMatchObject({ errorCode: "ai_disabled" });
    expect(off.calls.startSession).toBeUndefined();

    const verifyRes = await executeComputerUseTool(
      "computer_verify",
      { session_id: SESSION, expected_state: "B5" },
      off.deps
    );
    expect(verifyRes.error).toMatchObject({ errorCode: "ai_disabled" });
    expect(off.calls.observe).toBeUndefined();

    const resumeRes = await executeComputerUseTool(
      "computer_resume_after_handoff",
      { session_id: SESSION },
      off.deps
    );
    expect(resumeRes.error).toMatchObject({ errorCode: "ai_disabled" });
    expect(off.calls.resumeSession).toBeUndefined();

    // Stop and handoff remain reachable while AI is disabled.
    expect(await executeComputerUseTool("computer_request_handoff", { session_id: SESSION, reason: "sign-in" }, off.deps))
      .toMatchObject({ state: "HANDOFF" });
    expect(await executeComputerUseTool("computer_stop_session", { session_id: SESSION }, off.deps))
      .toMatchObject({ state: "STOPPED" });

    // If capture is revoked DURING dispatch, act skips its follow-up observe!
    let captureAllowed = true;
    const midRevoke = makeDeps({
      permissions: () => ({ capture: captureAllowed, input: captureAllowed, debug: false, remoteImage: false }),
      dispatch: async () => {
        captureAllowed = false;
        return { actionId: "act-1", generation: 1, dispatchedAt: 1, outcome: "succeeded", verification: { verified: true } };
      },
    });
    const actRes = await executeComputerUseTool(
      "computer_act",
      {
        session_id: SESSION,
        target_handle: "tgt-1",
        observation_id: "obs-1",
        action_id: "act-9",
        action: { kind: "scroll", direction: "up", amount: 1 },
      },
      midRevoke.deps
    );
    expect(actRes.postObservationId).toBeUndefined();
    expect(midRevoke.calls.observe).toBeUndefined();
  });

  it("public computer_act NEVER mints its own confirmation_required grant and echoes real plannerMode on start", async () => {
    const env = makeDeps();
    const started = await executeComputerUseTool("computer_start_session", { target_window_id: "win-1" }, env.deps);
    // Must echo summary.plannerMode, not hardcoded "local_only".
    expect(started.plannerMode).toBe("visual");

    await executeComputerUseTool(
      "computer_act",
      {
        session_id: SESSION,
        target_handle: "tgt-1",
        observation_id: "obs-1",
        action_id: "act-1",
        action: { kind: "click" },
      },
      env.deps
    );
    expect(env.calls.approveTask).toBeUndefined();
  });

  it("binds conversation owner, trusted user window selection, and user handoff confirmation", async () => {
    const authority = createComputerUseSessionAuthority();
    const env = makeDeps({
      assertTrustedStart: (windowId, ctx) => authority.assertWindowSelected(windowId, ctx?.conversationId),
      onSessionStarted: (summary, ctx) => authority.bindSessionOwner(summary.sessionId, ctx?.conversationId),
      assertSessionOwner: (sessionId, ctx) => authority.assertSessionOwner(sessionId, ctx?.conversationId),
      assertHandoffConfirmed: (sessionId) => authority.assertHandoffConfirmed(sessionId),
      onSessionStopped: (sessionId) => authority.clearSession(sessionId),
    });

    // Starting without user selection fails closed.
    const unselected = await executeComputerUseTool(
      "computer_start_session",
      { target_window_id: "win-1" },
      env.deps,
      { conversationId: "conv-A" }
    );
    expect(unselected.error).toMatchObject({ errorCode: "permission_denied" });
    expect(env.calls.startSession).toBeUndefined();

    // User selects win-1 for conv-A -> start succeeds and binds conv-A.
    authority.recordUserWindowSelection("win-1", "conv-A");
    const started = await executeComputerUseTool(
      "computer_start_session",
      { target_window_id: "win-1" },
      env.deps,
      { conversationId: "conv-A" }
    );
    expect(started.sessionId).toBe(SESSION);

    // A different conversation cannot observe or act on conv-A's session.
    const foreignObs = await executeComputerUseTool(
      "computer_observe",
      { session_id: SESSION },
      env.deps,
      { conversationId: "conv-B" }
    );
    expect(foreignObs.error).toMatchObject({ errorCode: "permission_denied" });

    // Resuming from handoff without explicit user handoff confirmation fails closed.
    const unconfirmedResume = await executeComputerUseTool(
      "computer_resume_after_handoff",
      { session_id: SESSION },
      env.deps,
      { conversationId: "conv-A" }
    );
    expect(unconfirmedResume.error).toMatchObject({ errorCode: "permission_denied" });
    expect(env.calls.resumeSession).toBeUndefined();

    // Once user confirms handoff resolution, resume succeeds.
    authority.confirmHandoffResolved(SESSION);
    const confirmedResume = await executeComputerUseTool(
      "computer_resume_after_handoff",
      { session_id: SESSION },
      env.deps,
      { conversationId: "conv-A" }
    );
    expect(confirmedResume.state).toBe("READY");
  });
});

describe("R04: native safety validation of drag ends, focused window, and native hit ownership", () => {
  const SOURCE: ComputerUseResolvedTarget = {
    handle: "cut_src",
    sessionId: "s1",
    generation: 1,
    observationId: "obs-1",
    capturePoint: { x: 100, y: 100 },
    region: { x: 90, y: 90, width: 20, height: 20 },
    source: "accessibility",
    createdAt: Date.now(),
    expiresAt: Date.now() + 10_000,
  };
  const DEST_ON_OWN: ComputerUseResolvedTarget = {
    ...SOURCE,
    handle: "cut_dst",
    capturePoint: { x: 2100, y: 100 }, // lands inside ownWindowScreenRects [2000..2400, 0..300]
  };
  const DEST_SAFE: ComputerUseResolvedTarget = {
    ...SOURCE,
    handle: "cut_dst_safe",
    capturePoint: { x: 300, y: 300 },
  };

  function makeSafety(overrides: Partial<ComputerUseSafetyProviders> = {}): ComputerUseSafetyService {
    return new ComputerUseSafetyService({
      ownWindowScreenRects: () => [{ x: 2000, y: 0, width: 400, height: 300 }],
      ownWindowFocused: () => false,
      foregroundWindowId: () => "win-1",
      targetProcessId: () => 4321,
      ownProcessIds: new Set([999]),
      elevation: new ComputerUseElevationService({
        hostIntegrity: async () => "medium",
        processIntegrity: async () => "medium",
      }),
      captureToExecutorFor: () => ({ scaleX: 1, scaleY: 1, originX: 0, originY: 0 }),
      ...overrides,
    });
  }

  it("refuses drag when destination target is missing or lands on an own window", async () => {
    const safety = makeSafety();
    const missingDest = await safety.preDispatchCheck({
      sessionId: "s1",
      generation: 1,
      request: { actionKind: "drag", targetHandle: "cut_src", toHandle: "cut_dst", observationId: "obs-1" },
      target: SOURCE,
      targetWindowId: "win-1",
    });
    expect(missingDest).toMatchObject({ allowed: false, errorCode: "coordinates_invalid" });

    const ownDest = await safety.preDispatchCheck({
      sessionId: "s1",
      generation: 1,
      request: { actionKind: "drag", targetHandle: "cut_src", toHandle: "cut_dst", observationId: "obs-1" },
      target: SOURCE,
      destinationTarget: DEST_ON_OWN,
      targetWindowId: "win-1",
    });
    expect(ownDest).toMatchObject({ allowed: false, errorCode: "own_window" });
  });

  it("refuses pointer input when own window or another app has focus", async () => {
    const ownFocused = makeSafety({ ownWindowFocused: () => true });
    expect(
      await ownFocused.preDispatchCheck({
        sessionId: "s1",
        generation: 1,
        request: { actionKind: "click", targetHandle: "cut_src", observationId: "obs-1" },
        target: SOURCE,
        targetWindowId: "win-1",
      })
    ).toMatchObject({ allowed: false, errorCode: "own_window" });

    const otherApp = makeSafety({ foregroundWindowId: () => "other-win" });
    expect(
      await otherApp.preDispatchCheck({
        sessionId: "s1",
        generation: 1,
        request: { actionKind: "click", targetHandle: "cut_src", observationId: "obs-1" },
        target: SOURCE,
        targetWindowId: "win-1",
      })
    ).toMatchObject({ allowed: false, errorCode: "unsupported_target" });
  });

  it("checks final native hit-ownership on both source and drag destination points", async () => {
    const seenPoints: Array<{ x: number; y: number }> = [];
    const safety = makeSafety({
      hitOwnerAtPoint: async (pt) => {
        seenPoints.push(pt);
        if (pt.x === 300 && pt.y === 300) {
          return { processId: 999, isOwnProcess: true };
        }
        return { processId: 4321, isOwnProcess: false };
      },
    });
    const verdict = await safety.preDispatchCheck({
      sessionId: "s1",
      generation: 1,
      request: { actionKind: "drag", targetHandle: "cut_src", toHandle: "cut_dst_safe", observationId: "obs-1" },
      target: SOURCE,
      destinationTarget: DEST_SAFE,
      targetWindowId: "win-1",
    });
    expect(seenPoints).toEqual([{ x: 100, y: 100 }, { x: 300, y: 300 }]);
    expect(verdict).toMatchObject({ allowed: false, errorCode: "own_window" });
  });
});

describe("R04: planner mode across non-READY states and per-attachment consent/suppression", () => {
  const stop: ComputerUseStopController = {
    register: async () => "Ctrl+Alt+Shift+S",
    unregister: async () => undefined,
    triggerStop: () => undefined,
  };
  const allowSafety: ComputerUseSafetyController = {
    preStartCheck: async () => ({ allowed: true }),
    preDispatchCheck: async () => ({ allowed: true }),
  };

  it("applies setPlannerMode while PAUSED/HANDOFF (preserved across Resume) and while OBSERVING (revoking in-flight capture)", async () => {
    let resolveObserve!: (o: ComputerUseObservation) => void;
    let obsCount = 0;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: (_id, ctx) => {
        obsCount += 1;
        if (obsCount === 1) {
          return new Promise((r) => {
            resolveObserve = r;
          });
        }
        return Promise.resolve(obs({ metadata: { ...obs().metadata, observationId: `obs-${obsCount}`, generation: ctx?.generation ?? 1, requestId: ctx?.requestId } }));
      },
      dispatchInput: async () => ({ dispatchedAt: 1 }),
      dispose: async () => undefined,
    };
    const supervisor = new ComputerUseSupervisor({ adapter, stopController: stop, safety: allowSafety });
    const session = await supervisor.startSession({
      targetWindowId: "win-1",
      plannerMode: "visual",
      groundingModelRuntimeId: null,
    });

    // While OBSERVING, disabling visual mode revokes generation immediately and invalidates the in-flight capture.
    const inFlightObserve = supervisor.observe(session.sessionId);
    const revoked = supervisor.setPlannerMode(session.sessionId, "local_only");
    expect(revoked.plannerMode).toBe("local_only");
    expect(revoked.generation).toBeGreaterThan(session.generation);
    resolveObserve(obs({ metadata: { ...obs().metadata, generation: session.generation } }));
    await expect(inFlightObserve).rejects.toMatchObject({ code: "target_stale" });

    // While PAUSED, mode change is accepted (never dropped!) and preserved across Resume.
    await supervisor.pauseSession(session.sessionId, "user_request");
    const updatedWhilePaused = supervisor.setPlannerMode(session.sessionId, "visual");
    expect(updatedWhilePaused.state).toBe("PAUSED");
    expect(updatedWhilePaused.plannerMode).toBe("visual");
    const resumed = await supervisor.resumeSession(session.sessionId);
    expect(resumed.state).toBe("READY");
    expect(resumed.plannerMode).toBe("visual");
    await supervisor.stopSession(session.sessionId);
  });

  it("evaluates per-attachment consent and suppresses remote images on sensitive/password/handoff states", () => {
    const provider = { provider: "openai", modelId: "gpt-4.1", supportsImageInput: true };
    const consentedSettings = {
      ...DEFAULT_COMPUTER_USE_SETTINGS,
      visualPlannerEnabled: true,
      visualPlannerConsent: {
        provider: "openai",
        modelId: "gpt-4.1",
        policyRevision: VISUAL_PLANNER_POLICY_REVISION,
        grantedAt: 1,
      },
    };

    const allowed = evaluateObservationAttachment({
      settings: consentedSettings,
      provider,
      aiEnabled: true,
      sessionPlannerMode: "visual",
      sessionState: "READY",
      observation: obs(),
    });
    expect(allowed).toEqual({ plannerMode: "visual", plannerImageAttached: true });

    // Password field in observation suppresses remote image attachment!
    const passwordObs = obs({
      elements: [{ elementId: "p1", role: "password", name: "Password", bounds: { x: 0, y: 0, width: 100, height: 20 } }],
    });
    const suppressed = evaluateObservationAttachment({
      settings: consentedSettings,
      provider,
      aiEnabled: true,
      sessionPlannerMode: "visual",
      sessionState: "READY",
      observation: passwordObs,
    });
    expect(suppressed).toEqual({ plannerMode: "visual", plannerImageAttached: false, suppressedReason: expect.any(String) });

    // Provider changed -> stale consent immediately suppresses remote image attachment!
    const staleProvider = evaluateObservationAttachment({
      settings: consentedSettings,
      provider: { provider: "anthropic", modelId: "claude-sonnet-5", supportsImageInput: true },
      aiEnabled: true,
      sessionPlannerMode: "visual",
      sessionState: "READY",
      observation: obs(),
    });
    expect(staleProvider).toEqual({ plannerMode: "local_only", plannerImageAttached: false, suppressedReason: expect.any(String) });
  });
});
