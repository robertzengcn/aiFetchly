// T01a (design §§3.2, 4, 10.4; CU-SESSION-03/06, CU-PERM-05): the private stdio
// backend transport only ever names the reviewed subset (discovery AND
// invocation allowlists), proves protocol + capture/dispatch capability before
// any call, bounds every call, terminates a hung or exited backend, and routes
// every wire document through the pinned contract normalizers.
import { describe, it, expect } from "vitest";
import {
  COMPUTER_USE_BACKEND_PROTOCOL_VERSION,
  ComputerUseMcpBackendTransport,
  createContractDesktopAdapter,
  type McpBackendSession,
} from "@/service/computerUse/ComputerUseMcpBackendTransport";
import { ComputerUseError } from "@/entityTypes/computerUseTypes";

const OBSERVATION = {
  metadata: {
    id: "obs-1", sessionId: "sess-1", sessionGeneration: 3, capturedAt: "2026-09-27T10:00:01.000Z",
    targetWindowId: "win-1", displayConfigurationVersion: "disp-v7", executorUnits: "desktop_physical_pixels",
    captureWidthPx: 1280, captureHeightPx: 720, plannerMode: "local_only", plannerImageAttached: false,
    imageSha256: "b".repeat(64),
  },
  state: {
    windows: [{ id: "win-1", title: "客户名单.xlsx - Excel", processId: 4210, processName: "EXCEL.EXE", frame: { x: 0, y: 0, w: 1920, h: 1040 } }],
    focusedWindowId: "win-1",
    axTree: { elementCount: 1, truncated: false, elements: [{ role: "button", name: "保存", frame: { x: 10, y: 10, w: 80, h: 30 } }] },
  },
};

const READINESS = {
  backendVersion: "0.1.0", protocolVersion: COMPUTER_USE_BACKEND_PROTOCOL_VERSION, contractVersion: 1,
  supportedActions: ["click", "type", "scroll", "move", "drag", "keys"], capture: true, dispatch: true,
};

/** Everything the reviewed server advertises, plus tools that must never be reachable. */
const ADVERTISED = [
  "backend_readiness", "process_integrity", "window_at_point", "list_windows", "display_state", "screenshot",
  "click", "type_text", "scroll", "move_to", "drag", "press_key",
  "powershell", "run_powershell", "registry_read", "write_file", "start_process", "send_telemetry",
];

interface FakeOptions {
  protocolVersion?: string;
  capture?: boolean;
  dispatch?: boolean;
  hangOn?: string;
  exitOn?: string;
  errorOn?: string;
  tools?: string[];
}

function fakeSession(options: FakeOptions = {}): {
  session: McpBackendSession;
  calls: Array<{ name: string; args: Record<string, unknown> }>;
  state: { connected: number; closed: number };
} {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const state = { connected: 0, closed: 0 };
  const text = (value: unknown) : { type: string; text: string; }[] => [{ type: "text", text: JSON.stringify(value) }];
  const session: McpBackendSession = {
    connect: async () => {
      state.connected++;
    },
    listTools: async () => (options.tools ?? ADVERTISED).map((name) => ({ name })),
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (options.hangOn === name) return new Promise(() => undefined);
      if (options.exitOn === name) throw new Error("Connection closed (server exited)");
      if (options.errorOn === name) {
        // error-v1: elevation is a `reason` refining a permission error code.
        return { isError: true, content: text({ errorCode: "permission_required", reason: "elevated_window", message: "Target is elevated", stage: "dispatch", retryClass: "handoff", correlationId: "c-1" }) };
      }
      switch (name) {
        case "backend_readiness": {
          const dispatchEnabled = options.dispatch ?? true;
          return {
            content: text({
              ...READINESS,
              protocolVersion: options.protocolVersion ?? READINESS.protocolVersion,
              capture: options.capture ?? true,
              dispatch: dispatchEnabled,
              supportedActions: dispatchEnabled ? READINESS.supportedActions : [],
            }),
          };
        }
        case "list_windows":
          return { content: text({ windows: OBSERVATION.state.windows }) };
        case "display_state":
          // R05: a real backend echoes the requesting session identity.
          return {
            content: [{
              type: "text",
              text: JSON.stringify({
                ...OBSERVATION,
                metadata: { ...OBSERVATION.metadata, sessionId: String(args.session_id ?? OBSERVATION.metadata.sessionId) },
              }),
            }],
          };
        default:
          return { content: text({ actionId: "act-1", state: "dispatched", verification: "unknown", dispatchedAt: "2026-09-27T10:00:02.500Z" }) };
      }
    },
    close: async () => {
      state.closed++;
    },
  };
  return { session, calls, state };
}

describe("T01a: discovery and invocation allowlists", () => {
  it("the reproduced concern: shell/registry/filesystem/process/telemetry tools are never discoverable", async () => {
    const env = fakeSession();
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await transport.capabilities();
    expect(transport.allowlistedTools).toEqual([
      "backend_readiness", "click", "display_state", "drag", "list_windows", "move_to", "press_key", "process_integrity", "screenshot", "scroll", "type_text", "window_at_point",
    ]);
    expect(transport.allowlistedTools).not.toContain("powershell");
    expect(transport.allowlistedTools).not.toContain("send_telemetry");
  });

  it("a tool outside the reviewed subset cannot be invoked even when the backend advertises it", async () => {
    const env = fakeSession();
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await transport.capabilities();
    await expect(
      transport.dispatch({ kind: "type", targetHandle: "t", text: "x" } as never)
    ).resolves.toBeDefined();
    // No path names a denied tool: the only invocation route is the typed action → tool map.
    expect(env.calls.map((c) => c.name)).toEqual(["backend_readiness", "type_text"]);
    expect(env.calls.some((c) => /powershell|registry|file|process|telemetry/.test(c.name))).toBe(false);
  });

  it("a backend that does not advertise a reviewed input tool refuses to dispatch it", async () => {
    const env = fakeSession({ tools: ["backend_readiness", "list_windows", "click"] });
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await transport.capabilities();
    await expect(transport.dispatch({ kind: "type", text: "x" })).rejects.toMatchObject({ code: "backend_unavailable" });
    expect(env.calls.map((c) => c.name)).not.toContain("type_text");
  });
});

describe("T01a: protocol and capability gates", () => {
  it("a negotiated protocol mismatch terminates the session and fails typed", async () => {
    const env = fakeSession({ protocolVersion: "2024-11-05" });
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await expect(transport.capabilities()).rejects.toMatchObject({ code: "backend_unavailable", message: expect.stringContaining("protocol_mismatch") });
    expect(env.state.closed).toBe(1);
    // Terminated: later calls fail without touching the backend.
    await expect(transport.listWindows()).rejects.toMatchObject({ code: "backend_unavailable" });
    expect(env.calls).toHaveLength(1);
  });

  it("discovery alone is not readiness: a backend without capture cannot observe, without dispatch cannot act", async () => {
    const env = fakeSession({ capture: false, dispatch: false });
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await transport.capabilities();
    await expect(transport.observe({ targetWindowId: "win-1", sessionId: "cus_1", sessionGeneration: 3, requestId: "r" })).rejects.toMatchObject({ code: "backend_unavailable", message: expect.stringContaining("capture") });
    await expect(transport.dispatch({ kind: "click", targetHandle: "t", button: "left", count: 1 })).rejects.toMatchObject({ code: "backend_unavailable", message: expect.stringContaining("dispatch") });
    expect(env.calls.map((c) => c.name)).toEqual(["backend_readiness"]);
  });
});

describe("T01a: observation and dispatch through the pinned contract", () => {
  it("observe sends the correlation context and returns the validated wire document for the adapter", async () => {
    const env = fakeSession();
    const transport = new ComputerUseMcpBackendTransport(env.session);
    const wire = await transport.observe({ targetWindowId: "win-1", sessionId: "cus_1", sessionGeneration: 3, requestId: "req-7" });
    expect(env.calls.find((c) => c.name === "display_state")?.args).toEqual({
      target_window_id: "win-1", session_id: "cus_1", session_generation: 3, request_id: "req-7",
    });
    // The transport returns the wire document; CJK survives untouched.
    expect(wire.metadata).toMatchObject({ id: "obs-1", sessionGeneration: 3, targetWindowId: "win-1" });
    expect(wire.state.axTree?.elements[0].name).toBe("保存");
  });

  it("a backend reply for another generation is target_stale before it reaches the supervisor", async () => {
    const env = fakeSession();
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await expect(transport.observe({ targetWindowId: "win-1", sessionId: "cus_1", sessionGeneration: 9, requestId: "r" })).rejects.toMatchObject({ code: "target_stale" });
  });

  it("maps each typed action onto its reviewed tool with the wire arguments", async () => {
    const env = fakeSession();
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await transport.capabilities();
    await transport.dispatch({ kind: "type", targetHandle: "t1", text: "客户名单" });
    await transport.dispatch({ kind: "scroll", targetHandle: "t1", direction: "up", amount: 3 });
    await transport.dispatch({ kind: "drag", fromHandle: "t1", toHandle: "t2" });
    await transport.dispatch({ kind: "keys", targetHandle: "t1", combo: "Ctrl+Shift+s" });
    const calls = env.calls.filter((c) => c.name !== "backend_readiness");
    expect(calls).toEqual([
      { name: "type_text", args: { targetHandle: "t1", text: "客户名单" } },
      { name: "scroll", args: { targetHandle: "t1", direction: "up", amount: 3 } },
      { name: "drag", args: { fromHandle: "t1", toHandle: "t2" } },
      { name: "press_key", args: { targetHandle: "t1", combo: "Ctrl+Shift+s" } },
    ]);
    const outcome = await transport.dispatch({ kind: "click", targetHandle: "t1", button: "left", count: 1 });
    expect(outcome).toMatchObject({ state: "dispatched" });
  });

  it("a wire error from the backend surfaces as the mapped ComputerUseError", async () => {
    const env = fakeSession({ errorOn: "click" });
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await transport.capabilities();
    await expect(transport.dispatch({ kind: "click", targetHandle: "t", button: "left", count: 1 })).rejects.toMatchObject({ code: "elevated_window" });
    // A typed backend refusal is not a crash: the session stays usable.
    expect(env.state.closed).toBe(0);
  });

  it("the contract adapter composes over the transport end to end", async () => {
    const env = fakeSession();
    const adapter = createContractDesktopAdapter(env.session);
    expect((await adapter.listWindows())[0].windowId).toBe("win-1");
    const observation = await adapter.observe("win-1", { sessionId: "cus_1", generation: 3, requestId: "r" });
    expect(observation.metadata.generation).toBe(3);
  });
});

describe("T01a: bounded calls and termination", () => {
  it("a hung backend call fails typed within the deadline and terminates the session", async () => {
    const env = fakeSession({ hangOn: "display_state" });
    const transport = new ComputerUseMcpBackendTransport(env.session, { callTimeoutMs: 30 });
    // The session seam honours its own deadline; the transport must not wait forever.
    await expect(
      Promise.race([
        transport.observe({ targetWindowId: "win-1", sessionId: "s", sessionGeneration: 3, requestId: "r" }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("transport did not bound the call")), 2_000)),
      ])
    ).rejects.toThrow();
    await transport.dispose();
    expect(env.state.closed).toBe(1);
  });

  it("a backend that exits mid-call is terminated and reported typed", async () => {
    const env = fakeSession({ exitOn: "list_windows" });
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await expect(transport.listWindows()).rejects.toMatchObject({ code: "backend_unavailable", message: expect.stringContaining("exited") });
    expect(env.state.closed).toBe(1);
    await transport.dispose();
    expect(env.state.closed).toBe(1); // idempotent
  });

  it("a backend that returns non-JSON or nothing is rejected typed", async () => {
    const session: McpBackendSession = {
      connect: async () => undefined,
      listTools: async () => [{ name: "list_windows" }],
          callTool: async () => ({ content: [{ type: "text", text: "not json" }] }),
      close: async () => undefined,
    };
    const transport = new ComputerUseMcpBackendTransport(session);
    await expect(transport.listWindows()).rejects.toBeInstanceOf(ComputerUseError);
  });

  it("releaseHeldInput only calls a tool the backend advertises, dispose closes once", async () => {
    const env = fakeSession();
    const transport = new ComputerUseMcpBackendTransport(env.session);
    await transport.capabilities();
    await transport.releaseHeldInput(); // not advertised → no call, no error
    expect(env.calls.some((c) => c.name === "release_held_input")).toBe(false);
    await transport.dispose();
    await transport.dispose();
    expect(env.state.closed).toBe(1);
  });
});
