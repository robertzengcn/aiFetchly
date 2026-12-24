// T01b (design §3.1; plugin plugin/tools.md): the nine public tools route
// through the supervisor with opaque handles only, bounded outputs, typed
// error envelopes, accessibility-first find, dispatch-vs-verification
// evidence and a post-observation reference. No raw backend tool or desktop
// coordinate ever reaches the model.
import { describe, it, expect } from "vitest";
import {
  COMPUTER_USE_TOOL_NAMES,
  executeComputerUseTool,
  executeComputerUseToolFromRegistry,
  setComputerUseHostToolDeps,
  isComputerUseToolingAvailable,
  type ComputerUseHostToolDeps,
} from "@/service/computerUse/ComputerUseHostTools";
import { ComputerUseError, type ComputerUseObservation } from "@/entityTypes/computerUseTypes";

const SESSION = "cus_00000000-0000-4000-8000-000000000001";

function observation(overrides: Partial<ComputerUseObservation> = {}): ComputerUseObservation {
  return {
    metadata: {
      observationId: "obs-1",
      generation: 1,
      capturedAt: Date.now(),
      targetWindowId: "win-1",
      foregroundWindowId: "win-1",
      targetBounds: { x: 0, y: 0, width: 1920, height: 1080 },
      displayConfigurationKey: "display-1",
      expiresAt: Date.now() + 10_000,
    },
    structuredText: 'pane "Sheet1"\nbutton "Save"\ncell "B5" = 42',
    elements: [
      { elementId: "e1", role: "button", name: "Save", bounds: { x: 100, y: 200, width: 80, height: 30 } },
      { elementId: "e2", role: "cell", name: "B5", bounds: { x: 10, y: 10, width: 60, height: 20 } },
      { elementId: "e3", role: "cell", name: "B6", bounds: { x: 10, y: 30, width: 60, height: 20 } },
    ],
    ...overrides,
  };
}

function deps(overrides: Partial<ComputerUseHostToolDeps> = {}): {
  deps: ComputerUseHostToolDeps;
  calls: Record<string, unknown[][]>;
} {
  const calls: Record<string, unknown[][]> = {};
  const record = (name: string, ...args: unknown[]) : number => (calls[name] ??= []).push(args);
  const base: ComputerUseHostToolDeps = {
    capabilities: () => ({
      available: true,
      backendVersion: "0.1.0",
      protocolVersion: "2025-06-18",
      supportedActions: ["click", "type", "scroll", "move", "keys"],
      grounder: { state: "not_installed", provider: "none" },
      plannerMode: "local_only",
      displaySupport: { multiMonitor: false, mixedDpi: false },
    }),
    startSession: async (input) => {
      record("startSession", input);
      return { sessionId: SESSION, state: "READY" } as never;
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
      return observation();
    },
    registerAccessibilityTarget: (_id, _obs, point, region) => {
      record("registerAccessibilityTarget", point, region);
      return { handle: "tgt-opaque" };
    },
    dispatch: async (id, request, actionClass) => {
      record("dispatch", id, request, actionClass);
      return { actionId: "act-1", generation: 1, dispatchedAt: 1, outcome: "succeeded", verification: { verified: true } };
    },
    approveTask: (input) => record("approveTask", input),
    permissions: () => ({ capture: true, input: true, debug: false, remoteImage: false }),
    ...overrides,
  };
  return { deps: base, calls };
}

describe("T01b: the nine public tools", () => {
  it("are exactly the published surface", () => {
    expect(COMPUTER_USE_TOOL_NAMES).toEqual([
      "computer_capabilities", "computer_start_session", "computer_observe", "computer_find",
      "computer_act", "computer_verify", "computer_request_handoff", "computer_resume_after_handoff", "computer_stop_session",
    ]);
  });

  it("capabilities reports the bounded backend state", async () => {
    const env = deps();
    expect(await executeComputerUseTool("computer_capabilities", {}, env.deps)).toMatchObject({ available: true, grounder: { state: "not_installed" } });
  });

  it("start/stop/handoff/resume drive the supervisor and return states, never coordinates", async () => {
    const env = deps();
    expect(await executeComputerUseTool("computer_start_session", { target_window_id: "win-1", purpose: "fill the lead list" }, env.deps)).toMatchObject({
      sessionId: SESSION,
      state: "READY",
      plannerMode: "local_only",
      scopedCapabilities: expect.objectContaining({ available: true }),
    });
    expect(await executeComputerUseTool("computer_request_handoff", { session_id: SESSION, reason: "sign-in prompt" }, env.deps)).toEqual({
      sessionId: SESSION,
      state: "HANDOFF",
      automaticInput: "revoked",
      inputRevoked: true,
    });
    expect(env.calls.pauseSession?.[0]).toEqual([SESSION, "handoff"]);
    const resumed = await executeComputerUseTool("computer_resume_after_handoff", { session_id: SESSION }, env.deps);
    expect(resumed.state).toBe("READY");
    // Resume carries a FRESH observation.
    expect((resumed.observation as Record<string, unknown>).observationId).toBe("obs-1");
    expect(await executeComputerUseTool("computer_stop_session", { session_id: SESSION }, env.deps)).toEqual({
      sessionId: SESSION,
      state: "STOPPED",
      stopped: true,
    });
    expect(JSON.stringify(resumed)).not.toMatch(/capturePoint|"x":\s*\d+/);
  });

  it("observe returns bounded structured state and never raw element coordinates", async () => {
    const env = deps();
    const result = await executeComputerUseTool("computer_observe", { session_id: SESSION }, env.deps);
    expect(result).toMatchObject({ observationId: "obs-1", elementCount: 3, executorUnits: "desktop_physical_pixels" });
    expect(JSON.stringify(result)).not.toContain('"bounds"');
    expect(JSON.stringify(result)).not.toContain('"x"');
  });

  it("find is accessibility-first: one match mints an opaque handle at the control's centre", async () => {
    const env = deps();
    const result = await executeComputerUseTool("computer_find", { session_id: SESSION, observation_id: "obs-1", target_description: "Save" }, env.deps);
    expect(result).toEqual({ targetHandle: "tgt-opaque", source: "accessibility", groundingSource: "accessibility" });
    // Centre of the Save button (100+40, 200+15), region = its bounds.
    expect(env.calls.registerAccessibilityTarget?.[0]).toEqual([{ x: 140, y: 215 }, { x: 100, y: 200, width: 80, height: 30 }]);
  });

  it("find reports ambiguity for several matches and not_found without any", async () => {
    const env = deps();
    const ambiguous = await executeComputerUseTool("computer_find", { session_id: SESSION, observation_id: "obs-1", target_description: "B" }, env.deps);
    expect(ambiguous.error).toMatchObject({ errorCode: "target_ambiguous", retryClass: "retry_same" });
    const missing = await executeComputerUseTool("computer_find", { session_id: SESSION, observation_id: "obs-1", target_description: "Delete" }, env.deps);
    expect(missing.error).toMatchObject({ errorCode: "target_not_found", retryClass: "retry_after_reobserve" });
  });

  it("find falls back to the vision grounder only when accessibility has no match", async () => {
    const visionCalls: unknown[] = [];
    const env = deps({
      findWithVision: async (...args) => {
        visionCalls.push(args);
        return { targetHandle: "tgt-vision", source: "vision" };
      },
    });
    expect(await executeComputerUseTool("computer_find", { session_id: SESSION, observation_id: "obs-1", target_description: "Delete" }, env.deps)).toEqual({ targetHandle: "tgt-vision", source: "vision", groundingSource: "vision" });
    expect(visionCalls).toHaveLength(1);
    // An accessibility hit never invokes the grounder.
    await executeComputerUseTool("computer_find", { session_id: SESSION, observation_id: "obs-1", target_description: "Save" }, env.deps);
    expect(visionCalls).toHaveLength(1);
  });

  it("find rejects a stale observation id before looking anything up", async () => {
    const env = deps();
    const result = await executeComputerUseTool("computer_find", { session_id: SESSION, observation_id: "obs-old", target_description: "Save" }, env.deps);
    expect(result.error).toMatchObject({ errorCode: "target_stale" });
    expect(env.calls.registerAccessibilityTarget).toBeUndefined();
  });

  it("act never self-mints approvals, dispatches the typed action and returns dispatched vs verification evidence", async () => {
    const env = deps();
    const result = await executeComputerUseTool("computer_act", {
      session_id: SESSION, target_handle: "tgt-opaque", observation_id: "obs-1", action_id: "act-9",
      action: { kind: "scroll", direction: "up", amount: 3 },
    }, env.deps);
    // Audit R04: model tool calls must never self-mint confirmation grants.
    expect(env.calls.approveTask).toBeUndefined();
    expect(env.calls.dispatch?.[0]?.[1]).toMatchObject({ actionKind: "scroll", direction: "up", amount: 3, targetHandle: "tgt-opaque" });
    expect(result).toMatchObject({ actionId: "act-9", outcome: "dispatched", verification: "satisfied", postObservationId: "obs-1" });
    expect(JSON.stringify(result)).not.toContain('"bounds"');
  });

  it("act maps supervisor outcomes onto the public outcome vocabulary with typed errors", async () => {
    const cases = [
      ["uncertain", { outcome: "uncertain", verification: { verified: false, reason: "post-action state not observed" } } as never, "uncertain", "unknown", "execution_uncertain", "none"],
      ["failed", { outcome: "failed", errorCode: "permission_denied" } as never, "not_dispatched", "unknown", "permission_denied", "retry_after_reobserve"],
      ["rejected", { outcome: "rejected", errorCode: "target_stale" } as never, "not_dispatched", "unknown", "target_stale", "retry_after_reobserve"],
      ["succeeded-unverified", { outcome: "uncertain", verification: { verified: false, reason: "x" } } as never, "uncertain", "unsatisfied", "execution_uncertain", "none"],
    ] as const;
    for (const [_label, outcome, expected, _v, code, retry] of cases) {
      const env = deps({ dispatch: async () => outcome });
      const result = await executeComputerUseTool("computer_act", {
        session_id: SESSION, target_handle: "tgt-opaque", observation_id: "obs-1", action_id: "act-1", action: { kind: "click" },
      }, env.deps);
      expect(result.outcome).toBe(expected);
      expect(result.error).toMatchObject({ errorCode: code, retryClass: retry });
    }
  });

  it("act rejects a drag without a destination and invalid action kinds up front", async () => {
    const env = deps();
    const noDestination = await executeComputerUseTool("computer_act", {
      session_id: SESSION, target_handle: "tgt-opaque", observation_id: "obs-1", action_id: "act-1", action: { kind: "drag" },
    }, env.deps);
    expect(noDestination.error).toMatchObject({ errorCode: "action_not_authorized" });
    const badKind = await executeComputerUseTool("computer_act", {
      session_id: SESSION, target_handle: "tgt-opaque", observation_id: "obs-1", action_id: "act-1", action: { kind: "format_disk" },
    }, env.deps);
    expect(badKind.error).toMatchObject({ errorCode: "action_not_authorized" });
    expect(env.calls.dispatch).toBeUndefined();
  });

  it("verify compares the expected state against a fresh observation and labels the method", async () => {
    const env = deps();
    expect(await executeComputerUseTool("computer_verify", { session_id: SESSION, expected_state: "B5" }, env.deps)).toMatchObject({ verification: "satisfied", method: "structured_text_contains" });
    expect(await executeComputerUseTool("computer_verify", { session_id: SESSION, expected_state: '"B99" = 7' }, env.deps)).toMatchObject({ verification: "unsatisfied" });
    expect(await executeComputerUseTool("computer_verify", { session_id: SESSION, expected_state: "B5", observation_id: "obs-stale" }, env.deps)).toMatchObject({ verification: "unknown" });
  });

  it("typed supervisor failures become error-v1 envelopes and never throw", async () => {
    const env = deps({
      startSession: async () => {
        throw new ComputerUseError("backend_unavailable", "No qualified desktop backend is installed for this target");
      },
      observe: async () => {
        throw new Error("transport crashed");
      },
    });
    expect((await executeComputerUseTool("computer_start_session", { target_window_id: "win-1" }, env.deps)).error).toMatchObject({
      errorCode: "backend_unavailable", stage: "readiness", retryClass: "none",
    });
    expect((await executeComputerUseTool("computer_observe", { session_id: SESSION }, env.deps)).error).toMatchObject({ errorCode: "backend_unavailable" });
  });

  it("T05: input off means locate-only — observe and find still work, act is refused", async () => {
    const env = deps({ permissions: () => ({ capture: false, input: false, debug: false, remoteImage: false }) });
    const off = deps({ permissions: () => ({ capture: true, input: false, debug: false, remoteImage: false }) });
    const observe = await executeComputerUseTool("computer_observe", { session_id: SESSION }, off.deps);
    expect(observe.observationId).toBe("obs-1");
    const find = await executeComputerUseTool("computer_find", { session_id: SESSION, observation_id: "obs-1", target_description: "Save" }, off.deps);
    expect(find.targetHandle).toBe("tgt-opaque");
    const act = await executeComputerUseTool("computer_act", { session_id: SESSION, target_handle: "tgt-opaque", observation_id: "obs-1", action_id: "a", action: { kind: "click" } }, off.deps);
    expect(act.error).toMatchObject({ errorCode: "permission_denied" });
    expect(off.calls.dispatch).toBeUndefined();
    void env;
  });

  it("T05: AI disabled refuses observation as ai_disabled before any capture", async () => {
    const off = deps({ permissions: () => ({ capture: false, input: true, debug: false, remoteImage: false }) });
    const result = await executeComputerUseTool("computer_observe", { session_id: SESSION }, off.deps);
    expect(result.error).toMatchObject({ errorCode: "ai_disabled" });
    expect(off.calls.observe).toBeUndefined();
    // Stop remains available regardless of permissions (audit D02).
    expect(await executeComputerUseTool("computer_stop_session", { session_id: SESSION }, off.deps)).toEqual({
      sessionId: SESSION,
      state: "STOPPED",
      stopped: true,
    });
  });

  it("invalid arguments and unknown session ids are rejected before any supervisor call", async () => {
    const env = deps();
    expect((await executeComputerUseTool("computer_observe", { session_id: "nope" }, env.deps)).error).toMatchObject({ errorCode: "action_not_authorized" });
    expect((await executeComputerUseTool("computer_stop_session", { session_id: SESSION, extra: 1 }, env.deps)).error).toMatchObject({ errorCode: "action_not_authorized" });
    expect(env.calls.observe).toBeUndefined();
  });
});

describe("T01b: registry and executor entry", () => {
  it("advertises the tools only on Windows with an installed surface", () => {
    setComputerUseHostToolDeps(null);
    expect(isComputerUseToolingAvailable()).toBe(false);
    setComputerUseHostToolDeps(deps().deps);
    expect(isComputerUseToolingAvailable()).toBe(process.platform === "win32");
    setComputerUseHostToolDeps(null);
  });

  it("routes through the installed surface and fails typed without one", async () => {
    setComputerUseHostToolDeps(deps().deps);
    expect(await executeComputerUseToolFromRegistry("computer_stop_session", { session_id: SESSION })).toEqual({
      sessionId: SESSION,
      state: "STOPPED",
      stopped: true,
    });
    setComputerUseHostToolDeps(null);
    expect((await executeComputerUseToolFromRegistry("computer_observe", { session_id: SESSION })).error).toMatchObject({ errorCode: "backend_unavailable", stage: "startup" });
    expect((await executeComputerUseToolFromRegistry("computer_format_disk", {})).error).toMatchObject({ errorCode: "protocol_mismatch" });
  });
});
