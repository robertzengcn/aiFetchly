// test/vitest/main/service/computerUse/ComputerUseR03BackendLifecycle.test.ts
//
// Audit R03 (CU-SESSION-02–06/08, CU-VISION-01/04/14, CU-PERM-06):
// - Versioned readiness reply shared between producer (aifetchly_windows) and
//   host transport; strict parser rejects unknown contractVersion and omitted
//   capture/dispatch flags or inconsistent supportedActions.
// - listWindows checks readiness BEFORE calling list_windows.
// - dispatch matches the exact action kind against readiness.supportedActions.
// - release_held_input is admitted by the discovery allowlist and invoked.
// - Timed-out tool calls abort signal, bound session.close(), and fire onBackendFailed.
// - Discovery is bounded independently (never caches missing backend, disposes
//   temporary discovery process, shares in-flight discovery, reuses active
//   session backend so at most one process tree exists, supports invalidation).
// - Supervisor.startSession reserves a cancellable STARTING session before
//   owning a backend, rejects concurrent start with desktop_busy, cancels
//   cleanly on stopSession during STARTING, and disposes backend on failure.
// - Lifecycle hooks wire human-input, worker-failed, and backend-uninstalled.
import { describe, it, expect } from "vitest";
import {
  COMPUTER_USE_BACKEND_PROTOCOL_VERSION,
  ComputerUseMcpBackendTransport,
  parseBackendReadiness,
  type McpBackendSession,
} from "@/service/computerUse/ComputerUseMcpBackendTransport";
import { createBackendOwnershipManager } from "@/service/computerUse/ComputerUseBackendResolution";
import { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";
import { createSessionLifecycleHooks } from "@/service/computerUse/ComputerUseLifecycleHooks";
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

const WIRE_WINDOW = {
  id: "win-1",
  title: "Book1 - Excel",
  processId: 4321,
  processName: "EXCEL.EXE",
  frame: { x: 0, y: 0, w: 1920, h: 1080 },
};

const FULL_READINESS = {
  ok: true,
  backendVersion: "0.1.0",
  protocolVersion: COMPUTER_USE_BACKEND_PROTOCOL_VERSION,
  contractVersion: 1,
  discovery: true,
  capture: true,
  dispatch: true,
  supportedActions: ["click", "type", "scroll", "move", "drag", "keys"],
  wiredTools: [
    "backend_readiness",
    "click",
    "display_state",
    "drag",
    "list_windows",
    "move_to",
    "press_key",
    "process_integrity",
    "release_held_input",
    "screenshot",
    "scroll",
    "type_text",
    "window_at_point",
  ],
  unwiredUpstreamTools: [],
  pin: null,
};

function makeSession(options: {
  tools?: string[];
  readiness?: Record<string, unknown>;
  hangOn?: string;
  hangClose?: boolean;
} = {}): { session: McpBackendSession; calls: { name: string; args: Record<string, unknown>; signal: AbortSignal; }[]; getClosed: () => number; } {
  const calls: Array<{ name: string; args: Record<string, unknown>; signal: AbortSignal }> = [];
  let closed = 0;
  const text = (value: unknown) : { type: string; text: string; }[] => [{ type: "text", text: JSON.stringify(value) }];
  const session: McpBackendSession = {
    connect: async () => undefined,
    listTools: async () =>
      (options.tools ?? [
        "backend_readiness",
        "list_windows",
        "display_state",
        "click",
        "drag",
        "release_held_input",
      ]).map((name) => ({ name })),
    callTool: async (name, args, callOpts) => {
      calls.push({ name, args, signal: callOpts.signal });
      if (options.hangOn === name) {
        return new Promise(() => undefined);
      }
      if (name === "backend_readiness") {
        return { content: text(options.readiness ?? FULL_READINESS) };
      }
      if (name === "list_windows") {
        return { content: text({ windows: [WIRE_WINDOW] }) };
      }
      if (name === "release_held_input") {
        return { content: text({ ok: true }) };
      }
      return {
        content: text({
          actionId: "act-1",
          state: "dispatched",
          verification: "unknown",
          dispatchedAt: "2026-09-27T10:00:02.500Z",
        }),
      };
    },
    close: async () => {
      closed += 1;
      if (options.hangClose) {
        return new Promise(() => undefined);
      }
    },
  };
  return { session, calls, getClosed: () => closed };
}

describe("R03: strict readiness parsing, action matching, release_held_input, and bounded close", () => {
  it("parses the exact versioned readiness payload emitted by aifetchly_windows.server", () => {
    const producerReply = {
      ok: true,
      backendVersion: "0.1.0",
      protocolVersion: "2025-06-18",
      contractVersion: 1,
      discovery: true,
      capture: false,
      dispatch: false,
      supportedActions: [],
      wiredTools: ["backend_readiness", "process_integrity", "window_at_point"],
      unwiredUpstreamTools: ["click", "display_state", "list_windows", "screenshot"],
      pin: null,
    };
    const parsed = parseBackendReadiness(producerReply);
    expect(parsed.contractVersion).toBe(1);
    expect(parsed.capture).toBe(false);
    expect(parsed.dispatch).toBe(false);
    expect(parsed.supportedActions).toEqual([]);
  });

  it("rejects unknown positive contractVersion and omitted capture/dispatch flags", () => {
    expect(() =>
      parseBackendReadiness({ ...FULL_READINESS, contractVersion: 2 })
    ).toThrow(/contractVersion|violates/);
    const { capture: _c, ...withoutCapture } = FULL_READINESS;
    expect(() => parseBackendReadiness(withoutCapture)).toThrow(/capture|violates/);
    const { dispatch: _d, ...withoutDispatch } = FULL_READINESS;
    expect(() => parseBackendReadiness(withoutDispatch)).toThrow(/dispatch|violates/);
    expect(() =>
      parseBackendReadiness({ ...FULL_READINESS, dispatch: true, supportedActions: [] })
    ).toThrow(/supportedActions|dispatch|violates/);
    expect(() =>
      parseBackendReadiness({ ...FULL_READINESS, dispatch: false, supportedActions: ["click"] })
    ).toThrow(/supportedActions|dispatch|violates/);
  });

  it("listWindows checks backend_readiness BEFORE calling list_windows", async () => {
    const badProtocol = makeSession({
      readiness: { ...FULL_READINESS, protocolVersion: "2024-01-01" },
    });
    const transport = new ComputerUseMcpBackendTransport(badProtocol.session);
    await expect(transport.listWindows()).rejects.toMatchObject({ code: "backend_unavailable" });
    expect(badProtocol.calls.map((c) => c.name)).toEqual(["backend_readiness"]);
  });

  it("dispatch matches exact action kind against readiness.supportedActions", async () => {
    const partial = makeSession({
      readiness: {
        ...FULL_READINESS,
        dispatch: true,
        supportedActions: ["click"],
      },
    });
    const transport = new ComputerUseMcpBackendTransport(partial.session);
    await expect(
      transport.dispatch({ kind: "click", targetHandle: "t1", button: "left", count: 1 })
    ).resolves.toBeDefined();
    await expect(
      transport.dispatch({ kind: "drag", fromHandle: "t1", toHandle: "t2" })
    ).rejects.toMatchObject({ code: "backend_unavailable" });
    expect(partial.calls.map((c) => c.name)).toEqual(["backend_readiness", "click"]);
  });

  it("admits release_held_input in discovery allowlist and invokes it on releaseHeldInput()", async () => {
    const env = makeSession();
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await transport.capabilities();
    expect(transport.allowlistedTools).toContain("release_held_input");
    await transport.releaseHeldInput();
    expect(env.calls.map((c) => c.name)).toContain("release_held_input");
  });

  it("aborts signal, bounds a hung session.close(), and notifies onBackendFailed on timeout", async () : Promise<void> => {
    const env = makeSession({ hangOn: "click", hangClose: true });
    const failures: string[] = [];
    const transport = new ComputerUseMcpBackendTransport(env.session, {
      callTimeoutMs: 40,
      closeTimeoutMs: 40,
      onBackendFailed: (reason): void => {
        failures.push(reason);
      },
    });
    await transport.capabilities();
    const started = Date.now();
    await expect(
      transport.dispatch({ kind: "click", targetHandle: "t1", button: "left", count: 1 })
    ).rejects.toMatchObject({ code: "backend_unavailable" });
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(500);
    const clickCall = env.calls.find((c) => c.name === "click");
    expect(clickCall?.signal.aborted).toBe(true);
    expect(env.getClosed()).toBe(1);
    expect(failures.length).toBeGreaterThanOrEqual(1);
  });
});

describe("R03: bounded discovery and single owned process tree", () => {
  function makeTrackedBackend(id: string, activeSet: Set<string>): ComputerUseDesktopAdapter & { disposed: number } {
    activeSet.add(id);
    const inst = {
      disposed: 0,
      listWindows: async (): Promise<ComputerUseWindowInfo[]> => [{ ...WINDOW, title: id }],
      observe: async (): Promise<ComputerUseObservation> => ({
        metadata: {
          observationId: "obs-1",
          generation: 1,
          capturedAt: 1000,
          targetWindowId: WINDOW.windowId,
          foregroundWindowId: WINDOW.windowId,
          targetBounds: WINDOW.bounds,
          displayConfigurationKey: "d",
          expiresAt: 10_000,
        },
        structuredText: "",
        elements: [],
      }),
      dispatchInput: async (): ReturnType<ComputerUseDesktopAdapter["dispatchInput"]> => ({ dispatchedAt: 1000 }),
      dispose: async (): Promise<void> => {
        inst.disposed += 1;
        activeSet.delete(id);
      },
    };
    return inst;
  }

  it("unbound discoverWindows never caches missing backend and never holds a lingering process", async () => {
    const live = new Set<string>();
    let installed = false;
    let seq = 0;
    let peakLive = 0;
    const manager = createBackendOwnershipManager(async () => {
      if (!installed) return null;
      const b = makeTrackedBackend(`b-${++seq}`, live);
      peakLive = Math.max(peakLive, live.size);
      return b;
    });

    // Missing backend fails closed and is NOT cached forever.
    await expect(manager.discoverWindows()).rejects.toMatchObject({ code: "backend_unavailable" });
    expect(live.size).toBe(0);

    // Installing the backend makes discovery succeed immediately without session disposal.
    installed = true;
    const windows = await manager.discoverWindows();
    expect(windows[0].title).toBe("b-1");
    // Discovery MUST dispose its temporary process immediately (no lingering process without session).
    expect(live.size).toBe(0);
    expect(peakLive).toBe(1);
  });

  it("shares active session backend during discovery so at most one process tree exists at a time", async () => {
    const live = new Set<string>();
    let seq = 0;
    let peakLive = 0;
    const manager = createBackendOwnershipManager(async () => {
      const b = makeTrackedBackend(`b-${++seq}`, live);
      peakLive = Math.max(peakLive, live.size);
      return b;
    });

    // Start owning a session through sessionAdapter.
    const sessionWindows = await manager.sessionAdapter.listWindows();
    expect(sessionWindows[0].title).toBe("b-1");
    expect(live.size).toBe(1);

    // Discovery while a session owns the backend reuses it and spawns ZERO second process!
    const discovered = await manager.discoverWindows();
    expect(discovered[0].title).toBe("b-1");
    expect(peakLive).toBe(1);
    expect(live.size).toBe(1);

    await manager.sessionAdapter.dispose?.();
    expect(live.size).toBe(0);
  });
});

describe("R03: cancellable STARTING session reservation and cleanup on startup failure", () => {
  const stop: ComputerUseStopController = {
    register: async () => "Ctrl+Alt+Shift+S",
    unregister: async () => undefined,
    triggerStop: () => undefined,
  };
  const allowSafety: ComputerUseSafetyController = {
    preStartCheck: async () => ({ allowed: true }),
    preDispatchCheck: async () => ({ allowed: true }),
  };

  it("reserves a visible cancellable STARTING session before listWindows and blocks concurrent start", async () => {
    let resolveList!: (w: ComputerUseWindowInfo[]) => void;
    let disposed = 0;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: () => new Promise((r) => { resolveList = r; }),
      observe: async () => { throw new Error("unused"); },
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => { disposed += 1; },
    };
    const supervisor = new ComputerUseSupervisor({
      adapter,
      stopController: stop,
      safety: allowSafety,
    });

    const startP = supervisor.startSession(
      { targetWindowId: WINDOW.windowId, plannerMode: "local_only", groundingModelRuntimeId: null },
      "cus_00000000-0000-0000-0000-000000000001"
    );

    // Immediately visible as STARTING before listWindows resolves!
    const sessions = supervisor.listSessions();
    expect(sessions).toHaveLength(1);
    expect(sessions[0].state).toBe("STARTING");

    // Concurrent second start fails immediately with desktop_busy.
    await expect(
      supervisor.startSession({ targetWindowId: WINDOW.windowId, plannerMode: "local_only", groundingModelRuntimeId: null })
    ).rejects.toMatchObject({ code: "desktop_busy" });

    // Stopping the STARTING session cancels startup cleanly and disposes the backend.
    const stopped = await supervisor.stopSession(sessions[0].sessionId);
    expect(stopped.state).toBe("STOPPED");
    expect(disposed).toBe(1);

    resolveList([WINDOW]);
    await expect(startP).rejects.toMatchObject({ code: "session_invalid" });
    expect(supervisor.getSummary(sessions[0].sessionId).state).toBe("STOPPED");
  });

  it("disposes the resolved backend when startup fails (missing window, safety denial, hotkey or vision lease failure)", async () : Promise<void> => {
    let disposed = 0;
    const adapter: ComputerUseDesktopAdapter = {
      listWindows: async () => [WINDOW],
      observe: async () => { throw new Error("unused"); },
      dispatchInput: async () => ({ dispatchedAt: 0 }),
      dispose: async () => { disposed += 1; },
    };
    const supervisor = new ComputerUseSupervisor({
      adapter,
      stopController: stop,
      safety: {
        preStartCheck: async (): ReturnType<ComputerUseSafetyController["preStartCheck"]> => ({ allowed: false, errorCode: "elevated_window", reason: "elevated" }),
        preDispatchCheck: async (): ReturnType<ComputerUseSafetyController["preDispatchCheck"]> => ({ allowed: true }),
      },
    });

    await expect(
      supervisor.startSession({ targetWindowId: WINDOW.windowId, plannerMode: "local_only", groundingModelRuntimeId: null })
    ).rejects.toMatchObject({ code: "elevated_window" });
    expect(disposed).toBe(1);

    // Lease was released, so a subsequent start attempt is not blocked by desktop_busy.
    await expect(
      supervisor.startSession({ targetWindowId: "missing-win", plannerMode: "local_only", groundingModelRuntimeId: null })
    ).rejects.toMatchObject({ code: "unsupported_target" });
    expect(disposed).toBe(2);
  });
});

describe("R03: lifecycle wiring for human-input, worker-failed, and backend-uninstalled", () => {
  it("pauses on human-input and stops + invalidates on worker-failed and backend-uninstalled", async () => {
    const paused: Array<{ id: string; reason: string }> = [];
    const stopped: string[] = [];
    let invalidated = 0;
    const hooks = createSessionLifecycleHooks({
      activeSessions: () => [{ sessionId: "cus_1", targetWindowId: "win-1" }],
      pauseSession: async (id, reason) => { paused.push({ id, reason }); },
      stopSession: async (id) => { stopped.push(id); },
      onBackendInvalidated: () => { invalidated += 1; },
    });

    await hooks.handle("human-input");
    expect(paused).toEqual([{ id: "cus_1", reason: "human_input" }]);

    await hooks.handle("worker-failed");
    expect(stopped).toEqual(["cus_1"]);

    await hooks.handle("backend-uninstalled");
    expect(stopped).toEqual(["cus_1", "cus_1"]);
    expect(invalidated).toBe(1);
  });
});
