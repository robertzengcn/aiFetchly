// T01 (design §§3–5, 9–10; CU-SESSION-01–03, CU-VISION-01–02/04–05): the host
// side of the pinned desktop contract (plugin contracts/desktop/*-v1). The
// normalizer turns the backend's wire observation into the supervisor's
// ComputerUseObservation (correlated by generation/request/window), maps
// host action kinds onto the contract's typed actions, turns wire outcomes
// and errors into the shared ComputerUseError codes, and the adapter passes
// the B02 correlation context through and echoes the request id. The wire
// fixture below is the plugin's `observation-ax-truncated.json`.
import { describe, it, expect } from "vitest";
import {
  ComputerUseContractDesktopAdapter,
  normalizeObservation,
  normalizeWindows,
  normalizeOutcome,
  normalizeWireError,
  toWireAction,
  type DesktopBackendTransport,
  type WireObservation,
} from "@/service/computerUse/ComputerUseContractDesktopAdapter";
import { ComputerUseError, type ComputerUseActionRequest, type ComputerUseErrorCode } from "@/entityTypes/computerUseTypes";

const WIRE_OBSERVATION: WireObservation = {
  metadata: {
    id: "obs-0002",
    sessionId: "sess-0001",
    sessionGeneration: 3,
    capturedAt: "2026-09-27T10:00:01.000Z",
    targetWindowId: "win-excel-001",
    displayConfigurationVersion: "disp-v7",
    executorUnits: "desktop_physical_pixels",
    captureWidthPx: 1280,
    captureHeightPx: 720,
    plannerMode: "local_only",
    plannerImageAttached: false,
    imageSha256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    downsampling: { originalWidthPx: 1920, originalHeightPx: 1080, method: "lanczos" },
  },
  state: {
    windows: [
      { id: "win-excel-001", title: "客户名单.xlsx - Excel", processId: 4210, processName: "EXCEL.EXE", frame: { x: 0, y: 0, w: 1920, h: 1040 } },
      { id: "win-other", title: "Other", processId: 1, frame: { x: 0, y: 0, w: 10, h: 10 } },
    ],
    focusedWindowId: "win-excel-001",
    axTree: {
      elementCount: 5000,
      truncated: true,
      elements: [
        { role: "pane", name: "工作表 Sheet1", frame: { x: 0, y: 40, w: 1920, h: 1000 } },
        { role: "header", name: "电子邮件", value: "", children: [2, 3] },
      ],
    },
  },
};

const request = (overrides: Partial<ComputerUseActionRequest>): ComputerUseActionRequest =>
  ({ actionKind: "click", targetHandle: "tgt-1", observationId: "obs-1", ...overrides }) as ComputerUseActionRequest;

describe("T01: normalizeObservation", () => {
  it("maps the contract wire shape onto the supervisor's observation", () => {
    const observation = normalizeObservation(WIRE_OBSERVATION, { expectedWindowId: "win-excel-001", expectedGeneration: 3, requestId: "obs_req", expiresAfterMs: 10_000 });
    expect(observation.metadata).toEqual({
      observationId: "obs-0002",
      generation: 3,
      requestId: "obs_req",
      capturedAt: Date.parse("2026-09-27T10:00:01.000Z"),
      targetWindowId: "win-excel-001",
      foregroundWindowId: "win-excel-001",
      targetBounds: { x: 0, y: 0, width: 1920, height: 1040 },
      displayConfigurationKey: "disp-v7",
      expiresAt: Date.parse("2026-09-27T10:00:01.000Z") + 10_000,
      // Audit R05: negotiated geometry, units and downsampling are preserved.
      executorUnits: "desktop_physical_pixels",
      captureWidthPx: 1280,
      captureHeightPx: 720,
      downsampling: { originalWidthPx: 1920, originalHeightPx: 1080, method: "lanczos" },
      imageSha256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      // T05: the step's planner mode and actual image-send flag travel with it.
      plannerMode: "local_only",
      plannerImageAttached: false,
    });
    // Elements without a frame cannot be targeted and are dropped.
    expect(observation.elements).toEqual([
      { elementId: "el-0", role: "pane", name: "工作表 Sheet1", bounds: { x: 0, y: 40, width: 1920, height: 1000 } },
    ]);
    expect(observation.structuredText).toContain("pane");
    expect(observation.structuredText).toContain("truncated");
  });

  it("rejects an observation that does not describe its target window", () => {
    expect(() => normalizeObservation(WIRE_OBSERVATION, { expectedWindowId: "win-missing", expiresAfterMs: 1 })).toThrow(/target window/i);
  });

  it("rejects a generation or window mismatch against the requesting context", () => {
    expect(() => normalizeObservation(WIRE_OBSERVATION, { expectedWindowId: "win-excel-001", expectedGeneration: 4, expiresAfterMs: 1 })).toThrow(ComputerUseError);
    expect(() => normalizeObservation({ ...WIRE_OBSERVATION, metadata: { ...WIRE_OBSERVATION.metadata, targetWindowId: "win-other" } }, { expectedWindowId: "win-excel-001", expiresAfterMs: 1 })).toThrow(/target window/i);
  });

  it("rejects malformed wire documents (additional fields, bad timestamp)", () => {
    expect(() => normalizeObservation({ ...WIRE_OBSERVATION, extra: true }, { expectedWindowId: "win-excel-001", expiresAfterMs: 1 })).toThrow(/contract/i);
    expect(() => normalizeObservation({ ...WIRE_OBSERVATION, metadata: { ...WIRE_OBSERVATION.metadata, capturedAt: "yesterday" } }, { expectedWindowId: "win-excel-001", expiresAfterMs: 1 })).toThrow(/capturedAt/i);
  });

  it("bounds the structured text for large trees", () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ role: "button", name: `Button ${i}`, frame: { x: i, y: 0, w: 1, h: 1 } }));
    const observation = normalizeObservation(
      { ...WIRE_OBSERVATION, state: { windows: WIRE_OBSERVATION.state.windows, axTree: { elementCount: 2000, truncated: false, elements: many } } },
      { expectedWindowId: "win-excel-001", expiresAfterMs: 1 }
    );
    expect(observation.structuredText.length).toBeLessThanOrEqual(8_000);
  });
});

describe("T01: normalizeWindows / toWireAction / normalizeOutcome / normalizeWireError", () => {
  it("maps window records", () => {
    expect(normalizeWindows(WIRE_OBSERVATION.state.windows)).toEqual([
      { windowId: "win-excel-001", title: "客户名单.xlsx - Excel", processName: "EXCEL.EXE", processId: 4210, bounds: { x: 0, y: 0, width: 1920, height: 1040 } },
      { windowId: "win-other", title: "Other", processName: "", processId: 1, bounds: { x: 0, y: 0, width: 10, height: 10 } },
    ]);
  });

  it("maps host action kinds onto the contract's typed actions", () => {
    expect(toWireAction(request({}))).toEqual({ kind: "click", targetHandle: "tgt-1", button: "left", count: 1 });
    expect(toWireAction(request({ actionKind: "double_click" }))).toEqual({ kind: "click", targetHandle: "tgt-1", button: "left", count: 2 });
    expect(toWireAction(request({ actionKind: "right_click" }))).toEqual({ kind: "click", targetHandle: "tgt-1", button: "right", count: 1 });
    expect(toWireAction(request({ actionKind: "type_text", text: "Ada Lovelace" }))).toEqual({ kind: "type", targetHandle: "tgt-1", text: "Ada Lovelace" });
    expect(toWireAction(request({ actionKind: "move_pointer" }))).toEqual({ kind: "move", targetHandle: "tgt-1" });
    expect(toWireAction(request({ actionKind: "hotkey", key: "s", modifiers: ["Ctrl", "Shift"] }))).toEqual({ kind: "keys", targetHandle: "tgt-1", combo: "Ctrl+Shift+s" });
    expect(toWireAction(request({ actionKind: "scroll" }))).toEqual({ kind: "scroll", targetHandle: "tgt-1", direction: "down", amount: 1 });
  });

  it("refuses gestures the contract cannot express from a single handle", () => {
    expect(() => toWireAction(request({ actionKind: "drag" }))).toThrow(/drag/i);
    expect(() => toWireAction(request({ actionKind: "type_text" }))).toThrow(/text/i);
  });

  it("T01b: scroll carries the caller's direction and a bounded amount instead of a hardcoded unit", () => {
    expect(toWireAction(request({ actionKind: "scroll", direction: "up", amount: 3 }))).toEqual({
      kind: "scroll", targetHandle: "tgt-1", direction: "up", amount: 3,
    });
    // Amounts beyond the bound are clamped; non-positive or fractional ones are refused.
    expect((toWireAction(request({ actionKind: "scroll", amount: 999 })) as { amount?: number }).amount).toBe(10);
    expect(() => toWireAction(request({ actionKind: "scroll", amount: 0 }))).toThrow(/amount/i);
    expect(() => toWireAction(request({ actionKind: "scroll", amount: 1.5 }))).toThrow(/amount/i);
  });

  it("T01b: a click honours the requested button; a drag uses two host-minted handles", () => {
    expect(toWireAction(request({ actionKind: "click", button: "middle" }))).toEqual({
      kind: "click", targetHandle: "tgt-1", button: "middle", count: 1,
    });
    expect(toWireAction(request({ actionKind: "drag", toHandle: "tgt-2" }))).toEqual({
      kind: "drag", fromHandle: "tgt-1", toHandle: "tgt-2",
    });
  });

  it("turns wire outcomes into dispatch timestamps or typed errors", () => {
    expect(normalizeOutcome({ actionId: "a", state: "dispatched", verification: "unknown", dispatchedAt: "2026-09-27T10:00:02.500Z" })).toMatchObject({ dispatchedAt: Date.parse("2026-09-27T10:00:02.500Z"), uncertain: false });
    // Audit R05: timestamped uncertainty is preserved as its own fact.
    expect(normalizeOutcome({ actionId: "a", state: "uncertain", verification: "unknown", dispatchedAt: "2026-09-27T10:00:02.500Z" })).toMatchObject({ dispatchedAt: Date.parse("2026-09-27T10:00:02.500Z"), uncertain: true });
    expect(() => normalizeOutcome({ actionId: "a", state: "uncertain", verification: "unknown" })).toThrow(/execution_uncertain/);
    // Audit R05: a dispatched outcome never gets a fabricated local timestamp.
    expect(() => normalizeOutcome({ actionId: "a", state: "dispatched", verification: "unknown" })).toThrow(/dispatchedAt/);
    expect(() => normalizeOutcome({ actionId: "a", state: "not_dispatched", verification: "unknown", errorCode: "focus_changed" })).toThrow(/focus/i);
    expect(() => normalizeOutcome({ actionId: "a", state: "failed", verification: "unsatisfied" })).toThrow(ComputerUseError);
  });

  it("maps contract error codes onto the shared host codes", () => {
    const code = (errorCode: string) : ComputerUseErrorCode => normalizeWireError({ errorCode, message: "m", stage: "dispatch", retryClass: "none", correlationId: "c" }).code;
    expect(code("desktop_busy")).toBe("desktop_busy");
    expect(code("stale_observation")).toBe("target_stale");
    expect(code("action_not_authorized")).toBe("permission_denied");
    expect(code("permission_required")).toBe("permission_denied");
    expect(code("model_not_ready")).toBe("model_not_ready");
    expect(code("protocol_mismatch")).toBe("unknown_error");
    const error = normalizeWireError({ errorCode: "unsupported_target", message: "locked", stage: "readiness", retryClass: "handoff", correlationId: "corr-1", reason: "protected_view" });
    expect(error.code).toBe("unsupported_target");
    expect(error.message).toContain("corr-1");
    // T01c: elevation is a contract `reason`, not an error code.
    expect(
      normalizeWireError({ errorCode: "permission_required", reason: "elevated_window", message: "Target is elevated", stage: "dispatch", retryClass: "handoff", correlationId: "c-9" }).code
    ).toBe("elevated_window");
    // T01c: unknown codes and leaked paths are contract violations, never surfaced.
    // The transport throws what the intake returns; a violation never carries the backend's text.
    expect(normalizeWireError({ errorCode: "super_unknown_error", message: "x", stage: "dispatch", retryClass: "none", correlationId: "c" })).toMatchObject({ code: "unknown_error", message: expect.stringContaining("outside error-v1") });
    const leak = normalizeWireError({ errorCode: "backend_unavailable", message: "failed reading C:\\Users\\robert\\leads.xlsx", stage: "startup", retryClass: "none", correlationId: "c" });
    expect(leak.code).toBe("unknown_error");
    expect(leak.message).toContain("leaks a filesystem path");
    expect(leak.message).not.toContain("leads.xlsx");
  });
});

describe("T01: ComputerUseContractDesktopAdapter", () => {
  function fakeTransport(overrides: Partial<DesktopBackendTransport> = {}): {
    transport: DesktopBackendTransport;
    calls: { observe: unknown[]; dispatch: unknown[]; release: number; dispose: number };
  } {
    const calls = { observe: [] as unknown[], dispatch: [] as unknown[], release: 0, dispose: 0 };
    const transport: DesktopBackendTransport = {
      capabilities: async () => ({ backendVersion: "0", protocolVersion: "2025-06-18", contractVersion: 1, supportedActions: [], permissions: { accessibility: "granted", screenRecording: "granted", inputMonitoring: "granted" }, plannerMode: "local_only", displaySupport: { multiMonitor: false, mixedDpi: false }, grounder: { state: "ready", provider: "cpu" } }),
      listWindows: async () => WIRE_OBSERVATION.state.windows,
      observe: async (request) => {
        calls.observe.push(request);
        // R05: a real backend echoes the requesting session and generation.
        return {
          ...WIRE_OBSERVATION,
          metadata: {
            ...WIRE_OBSERVATION.metadata,
            sessionId: request.sessionId ?? WIRE_OBSERVATION.metadata.sessionId,
            sessionGeneration: request.sessionGeneration ?? 3,
          },
        };
      },
      dispatch: async (action, context) => {
        calls.dispatch.push(action);
        return { actionId: context?.actionId ?? "a", state: "dispatched", verification: "unknown", dispatchedAt: "2026-09-27T10:00:02.500Z" };
      },
      releaseHeldInput: async () => {
        calls.release++;
      },
      dispose: async () => {
        calls.dispose++;
      },
      ...overrides,
    };
    return { transport, calls };
  }

  it("passes the correlation context to the backend and echoes the request id", async () => {
    const { transport, calls } = fakeTransport();
    const adapter = new ComputerUseContractDesktopAdapter(transport);
    const observation = await adapter.observe("win-excel-001", { sessionId: "cus_1", generation: 3, requestId: "obs_req_7" });
    expect(calls.observe[0]).toMatchObject({ targetWindowId: "win-excel-001", sessionId: "cus_1", sessionGeneration: 3, requestId: "obs_req_7" });
    expect(observation.metadata.requestId).toBe("obs_req_7");
    expect(observation.metadata.generation).toBe(3);
  });

  it("a backend reply for another generation is target_stale before it reaches the supervisor", async () => {
    // The backend answers with its cached generation 3 whatever was asked.
    const { transport } = fakeTransport({ observe: async () => WIRE_OBSERVATION });
    const adapter = new ComputerUseContractDesktopAdapter(transport);
    await expect(adapter.observe("win-excel-001", { sessionId: "cus_1", generation: 9, requestId: "r" })).rejects.toThrow(ComputerUseError);
  });

  it("lists windows through the normalizer", async () => {
    const adapter = new ComputerUseContractDesktopAdapter(fakeTransport().transport);
    expect((await adapter.listWindows())[0].windowId).toBe("win-excel-001");
  });

  it("dispatches typed actions and returns the backend's dispatch timestamp", async () => {
    const { transport, calls } = fakeTransport();
    const adapter = new ComputerUseContractDesktopAdapter(transport);
    const result = await adapter.dispatchInput(request({ actionKind: "type_text", text: "hi" }), { sessionId: "cus_1", generation: 3, actionId: "act_1" });
    expect(calls.dispatch[0]).toEqual({ kind: "type", targetHandle: "tgt-1", text: "hi" });
    expect(result.dispatchedAt).toBe(Date.parse("2026-09-27T10:00:02.500Z"));
  });

  it("a wire error from the backend surfaces as the mapped ComputerUseError", async () => {
    const { transport } = fakeTransport({
      dispatch: async () => {
        // error-v1: elevation is a `reason` refining a permission error code.
        throw { errorCode: "permission_required", reason: "elevated_window", message: "elevated", stage: "dispatch", retryClass: "none", correlationId: "c9" };
      },
    });
    const adapter = new ComputerUseContractDesktopAdapter(transport);
    await expect(adapter.dispatchInput(request({}), { sessionId: "s", generation: 1, actionId: "a" })).rejects.toMatchObject({ code: "elevated_window" });
  });

  it("releaseHeldInput and dispose delegate to the transport", async () => {
    const { transport, calls } = fakeTransport();
    const adapter = new ComputerUseContractDesktopAdapter(transport);
    await adapter.releaseHeldInput?.();
    await adapter.dispose?.();
    expect(calls).toMatchObject({ release: 1, dispose: 1 });
  });
});
