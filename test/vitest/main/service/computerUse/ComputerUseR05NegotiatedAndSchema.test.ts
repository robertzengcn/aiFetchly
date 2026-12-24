// test/vitest/main/service/computerUse/ComputerUseR05NegotiatedAndSchema.test.ts
//
// Audit R05 / T01 leftovers:
// - Public tools accept the published `public-tools-v1.schema.json` field names
//   (including `targetRef` on start) and emit the published result fields
//   (`scopedCapabilities`, `inputRevoked`, `observationId`, `stopped`).
// - Capabilities are derived from negotiated backend readiness + live
//   permissions + measured grounder provider — never static hardcoded actions
//   or a hardcoded "cpu" provider when nothing is installed or negotiated.
import { describe, it, expect } from "vitest";
import {
  executeComputerUseTool,
  type ComputerUseHostToolDeps,
} from "@/service/computerUse/ComputerUseHostTools";
import {
  createBackendOwnershipManager,
  deriveCapabilitiesSnapshot,
} from "@/service/computerUse/ComputerUseBackendResolution";
import {
  ComputerUseContractDesktopAdapter,
  type DesktopBackendTransport,
} from "@/service/computerUse/ComputerUseContractDesktopAdapter";
import type { ComputerUseObservation } from "@/entityTypes/computerUseTypes";

const SESSION = "cus_00000000-0000-4000-8000-000000000001";

function obs(): ComputerUseObservation {
  return {
    metadata: {
      observationId: "obs-42",
      generation: 1,
      capturedAt: Date.now(),
      targetWindowId: "win-1",
      foregroundWindowId: "win-1",
      targetBounds: { x: 0, y: 0, width: 1280, height: 720 },
      displayConfigurationKey: "disp-1",
      expiresAt: Date.now() + 10_000,
    },
    structuredText: 'button "Save"',
    elements: [{ elementId: "e1", role: "button", name: "Save", bounds: { x: 10, y: 10, width: 80, height: 30 } }],
  };
}

describe("R05: public tool contract alignment (public-tools-v1)", () => {
  const deps: ComputerUseHostToolDeps = {
    capabilities: () => ({
      available: true,
      backendVersion: "0.1.0",
      protocolVersion: "2025-06-18",
      contractVersion: 1,
      supportedActions: ["click", "type"],
      permissions: { accessibility: "granted", screenRecording: "granted", inputMonitoring: "granted" },
      grounder: { state: "not_installed", provider: "none" },
      plannerMode: "local_only",
      displaySupport: { multiMonitor: false, mixedDpi: false },
    }),
    startSession: async () =>
      ({
        sessionId: SESSION,
        state: "READY",
        generation: 1,
        plannerMode: "local_only",
        targetWindow: null,
        groundingModelRuntimeId: null,
        startedAt: 1,
        updatedAt: 1,
        stopHotkey: null,
      }) as never,
    stopSession: async (id) => ({ sessionId: id, state: "STOPPED" }) as never,
    pauseSession: async (id) => ({ sessionId: id, state: "HANDOFF" }) as never,
    resumeSession: async (id) => ({ sessionId: id, state: "READY" }) as never,
    observe: async () => obs(),
    currentObservation: () => obs(),
    registerAccessibilityTarget: () => ({ handle: "tgt-1" }),
    dispatch: async () => ({ actionId: "act-1", generation: 1, dispatchedAt: 1, outcome: "succeeded", verification: { verified: true } }),
    permissions: () => ({ capture: true, input: true, debug: false, remoteImage: false }),
  };

  it("accepts published targetRef on computer_start_session and includes scopedCapabilities", async () => {
    const started = await executeComputerUseTool(
      "computer_start_session",
      { targetRef: "win-1", purpose: "Fill lead list" },
      deps
    );
    expect(started.error).toBeUndefined();
    expect(started.sessionId).toBe(SESSION);
    expect(started.scopedCapabilities).toMatchObject({
      contractVersion: 1,
      supportedActions: ["click", "type"],
    });
  });

  it("emits published lifecycle fields on handoff, resume, and stop", async () => {
    const handoff = await executeComputerUseTool(
      "computer_request_handoff",
      { sessionId: SESSION, reason: "sign-in required" },
      deps
    );
    expect(handoff).toMatchObject({ sessionId: SESSION, state: "HANDOFF", inputRevoked: true });

    const resumed = await executeComputerUseTool(
      "computer_resume_after_handoff",
      { sessionId: SESSION },
      deps
    );
    expect(resumed).toMatchObject({ sessionId: SESSION, state: "READY", observationId: "obs-42" });

    const stopped = await executeComputerUseTool(
      "computer_stop_session",
      { sessionId: SESSION },
      deps
    );
    expect(stopped).toMatchObject({ sessionId: SESSION, state: "STOPPED", stopped: true });
  });
});

describe("R05: negotiated capabilities (never static actions or hardcoded cpu)", () => {
  it("reports unavailable with empty actions and no provider when no backend is negotiated", () => {
    const caps = deriveCapabilitiesSnapshot({
      platform: "win32",
      negotiated: null,
      groundingReadiness: "ready",
      groundingProvider: null,
      plannerMode: "local_only",
      permissions: { capture: true, input: true, debug: false, remoteImage: false },
    });
    expect(caps.available).toBe(false);
    expect(caps.supportedActions).toEqual([]);
    expect(caps.grounder).toEqual({ state: "ready", provider: "none" });
    expect(caps.permissions).toEqual({
      accessibility: "not_determined",
      screenRecording: "not_determined",
      inputMonitoring: "not_determined",
    });
  });

  it("reflects negotiated backend actions, permissions, displaySupport, and live host permission denials", () => {
    const caps = deriveCapabilitiesSnapshot({
      platform: "win32",
      negotiated: {
        backendVersion: "0.1.0",
        protocolVersion: "2025-06-18",
        contractVersion: 1,
        capture: true,
        dispatch: true,
        supportedActions: ["click", "type"],
        permissions: {
          accessibility: "granted",
          screenRecording: "granted",
          inputMonitoring: "granted",
        },
        displaySupport: { multiMonitor: true, mixedDpi: false },
      },
      groundingReadiness: "ready",
      groundingProvider: "dml",
      plannerMode: "visual",
      // Host locate-only: input permission is off -> supportedActions & inputMonitoring reflect it!
      permissions: { capture: true, input: false, debug: false, remoteImage: true },
    });
    expect(caps.available).toBe(true);
    expect(caps.backendVersion).toBe("0.1.0");
    expect(caps.contractVersion).toBe(1);
    expect(caps.supportedActions).toEqual([]);
    expect(caps.permissions).toEqual({
      accessibility: "granted",
      screenRecording: "granted",
      inputMonitoring: "denied",
    });
    expect(caps.displaySupport).toEqual({ multiMonitor: true, mixedDpi: false });
    expect(caps.grounder).toEqual({ state: "ready", provider: "dml" });
    expect(caps.plannerMode).toBe("visual_planner");
  });

  it("BackendOwnershipManager captures negotiated capabilities from the contract adapter", async () => {
    const transport: DesktopBackendTransport = {
      capabilities: async () => ({
        backendVersion: "0.2.0",
        protocolVersion: "2025-06-18",
        contractVersion: 1,
        capture: true,
        dispatch: true,
        supportedActions: ["click", "scroll"],
      }),
      listWindows: async () => [],
      observe: async () => {
        throw new Error("unused");
      },
      dispatch: async () => {
        throw new Error("unused");
      },
      dispose: async () => undefined,
    };
    const manager = createBackendOwnershipManager(async () => new ComputerUseContractDesktopAdapter(transport));
    expect(manager.lastCapabilities()).toBeNull();
    const caps = await manager.refreshCapabilities();
    expect(caps).toMatchObject({ backendVersion: "0.2.0", supportedActions: ["click", "scroll"] });
    expect(manager.lastCapabilities()).toMatchObject({ backendVersion: "0.2.0" });
    await manager.invalidate();
    expect(manager.lastCapabilities()).toBeNull();
  });
});
