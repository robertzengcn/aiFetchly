// Audit D02 (CU-SESSION-04/08, CU-PERM-01; design §§10.4–10.5): Stop, Pause
// and Take over are safety controls, not AI features. They must reach the
// supervisor while the AI gate is closed and even when the entitlement
// reconciliation the AI wrapper awaits never resolves. Operations that start
// or resume capture/inference/input stay gated. When AI authority is
// withdrawn during a session, active automation is revoked.
import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";

const handlers = new Map<string, (event: unknown, raw: unknown) => Promise<unknown>>();

vi.mock("electron", () : { ipcMain: { handle: (channel: string, h: (...args: unknown[]) => unknown) => void; }; } => ({
  ipcMain: {
    handle: (channel: string, h: (...args: unknown[]) => unknown): void => {
      handlers.set(channel, h as never);
    },
  },
}));

vi.mock("@/modules/Logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const ensureHostedAiEnabled = vi.fn<() => Promise<boolean>>();
vi.mock("@/service/AiFeatureGate", () : { ensureHostedAiEnabled: () => Promise<boolean>; ensureAiOrProviderEnabled: () => Promise<boolean>; isAiEnabled: () => boolean; isAiOrProviderEnabled: () => boolean; } => ({
  ensureHostedAiEnabled: () => ensureHostedAiEnabled(),
  ensureAiOrProviderEnabled: () => ensureHostedAiEnabled(),
  isAiEnabled: () => false,
  isAiOrProviderEnabled: () => false,
}));

import {
  registerComputerUseIpcHandlers,
  setComputerUseSettingsStore,
} from "@/main-process/communication/computer-use-ipc";
import { DEFAULT_COMPUTER_USE_SETTINGS, type ComputerUseSettings } from "@/entityTypes/computerUseTypes";
import {
  COMPUTER_USE_SESSION_START,
  COMPUTER_USE_SESSION_STOP,
  COMPUTER_USE_SESSION_PAUSE,
  COMPUTER_USE_SESSION_RESUME,
  COMPUTER_USE_SETTINGS_SET,
  COMPUTER_USE_BACKEND_STATUS,
  COMPUTER_USE_BACKEND_UNINSTALL,
  COMPUTER_USE_TRACES_LIST,
  COMPUTER_USE_TRACES_EXPORT,
  COMPUTER_USE_TRACES_PRUNE,
} from "@/config/channellist";

const stopped = { sessionId: "cus_00000000-0000-4000-8000-000000000001", state: "STOPPED" };

function register(overrides: Record<string, unknown> = {}): { listSessions: Mock<() => { sessionId: string; state: string; }[]>; startSession: Mock<() => Promise<{ sessionId: string; state: string; }>>; stopSession: Mock<() => Promise<{ sessionId: string; state: string; }>>; pauseSession: Mock<() => Promise<{ sessionId: string; state: string; }>>; resumeSession: Mock<() => Promise<{ sessionId: string; state: string; }>>; listWindows: Mock<() => Promise<never[]>>; groundingReadiness: Mock<() => string>; } {
  const deps = {
    listSessions: vi.fn(() => [{ sessionId: "cus_00000000-0000-4000-8000-000000000001", state: "READY" }]),
    startSession: vi.fn(async () => ({ sessionId: "cus_00000000-0000-4000-8000-000000000001", state: "READY" })),
    stopSession: vi.fn(async () => stopped),
    pauseSession: vi.fn(async () => ({ sessionId: "cus_00000000-0000-4000-8000-000000000001", state: "PAUSED" })),
    resumeSession: vi.fn(async () => ({ sessionId: "cus_00000000-0000-4000-8000-000000000001", state: "READY" })),
    listWindows: vi.fn(async () => []),
    groundingReadiness: vi.fn(() => "not_installed"),
  };
  registerComputerUseIpcHandlers({ ...deps, ...overrides } as never);
  return deps;
}

async function invoke(channel: string, raw: unknown): Promise<{ status: boolean; msg: string; data: unknown }> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`no handler for ${channel}`);
  return (await handler({}, raw)) as { status: boolean; msg: string; data: unknown };
}

describe("D02: Stop and Pause do not depend on AI entitlement", () => {
  beforeEach(() => {
    handlers.clear();
    ensureHostedAiEnabled.mockReset();
  });

  it("Stop reaches the supervisor while the gate is closed and the entitlement check is stalled", async () => {
    ensureHostedAiEnabled.mockImplementation(() => new Promise<boolean>(() => undefined));
    const deps = register();
    const result = await invoke(COMPUTER_USE_SESSION_STOP, { sessionId: "cus_00000000-0000-4000-8000-000000000001" });
    expect(deps.stopSession).toHaveBeenCalledWith("cus_00000000-0000-4000-8000-000000000001");
    expect(result.status).toBe(true);
    expect(ensureHostedAiEnabled).not.toHaveBeenCalled();
  });

  it("Pause and Take over (handoff) reach the supervisor without the AI gate", async () => {
    ensureHostedAiEnabled.mockImplementation(() => new Promise<boolean>(() => undefined));
    const deps = register();
    await invoke(COMPUTER_USE_SESSION_PAUSE, { sessionId: "cus_00000000-0000-4000-8000-000000000001", reason: "handoff" });
    expect(deps.pauseSession).toHaveBeenCalledWith("cus_00000000-0000-4000-8000-000000000001", "handoff");
    await invoke(COMPUTER_USE_SESSION_PAUSE, { sessionId: "cus_00000000-0000-4000-8000-000000000001" });
    expect(deps.pauseSession).toHaveBeenCalledWith("cus_00000000-0000-4000-8000-000000000001", undefined);
  });

  it("Start and Resume stay AI-gated: a closed gate blocks them before the supervisor", async () => {
    ensureHostedAiEnabled.mockResolvedValue(false);
    const deps = register();
    const start = await invoke(COMPUTER_USE_SESSION_START, { targetWindowId: "win-1" });
    expect(start.status).toBe(false);
    expect(deps.startSession).not.toHaveBeenCalled();
    await invoke(COMPUTER_USE_SESSION_RESUME, { sessionId: "cus_00000000-0000-4000-8000-000000000001" });
    expect(deps.resumeSession).not.toHaveBeenCalled();
  });

  it("Start still reaches the supervisor when the gate is open", async () => {
    ensureHostedAiEnabled.mockResolvedValue(true);
    const deps = register();
    const start = await invoke(COMPUTER_USE_SESSION_START, { targetWindowId: "win-1" });
    expect(start.status).toBe(true);
    expect(deps.startSession).toHaveBeenCalledWith({ targetWindowId: "win-1" });
  });
});

describe("T05: toggling the visual planner reaches live sessions", () => {
  const SESSION = "cus_00000000-0000-4000-8000-000000000001";
  const CONSENT = {
    provider: "openai", modelId: "gpt-4.1", policyRevision: "visual-planner-consent-v1", grantedAt: 1,
  };

  it("enabling (with consent) and then disabling notifies every active session with the new mode", async () => {
    // A persisting store: the enabled state must survive to the next set.
    let current: ComputerUseSettings = { ...DEFAULT_COMPUTER_USE_SETTINGS };
    setComputerUseSettingsStore({
      read: () => current,
      write: (settings) => {
        current = settings;
      },
    });
    const onPlannerModeChanged = vi.fn();
    register({ plannerProvider: () => ({ provider: "openai", modelId: "gpt-4.1", supportsImageInput: true }), onPlannerModeChanged });
    const enabled = await invoke(COMPUTER_USE_SETTINGS_SET, { visualPlannerEnabled: true, visualPlannerConsent: CONSENT });
    expect(enabled.status).toBe(true);
    expect(onPlannerModeChanged).toHaveBeenCalledWith(SESSION, "visual");
    onPlannerModeChanged.mockClear();
    const disabled = await invoke(COMPUTER_USE_SETTINGS_SET, { visualPlannerEnabled: false });
    expect(disabled.status).toBe(true);
    expect(onPlannerModeChanged).toHaveBeenCalledWith(SESSION, "local_only");
    // An unchanged value notifies nobody.
    onPlannerModeChanged.mockClear();
    await invoke(COMPUTER_USE_SETTINGS_SET, { visualPlannerEnabled: false });
    expect(onPlannerModeChanged).not.toHaveBeenCalled();
    setComputerUseSettingsStore(null);
  });

  it("R04: applies planner mode to live sessions BEFORE persisting settings", async () => {
    const order: string[] = [];
    let current: ComputerUseSettings = { ...DEFAULT_COMPUTER_USE_SETTINGS };
    setComputerUseSettingsStore({
      read: () => current,
      write: (settings) => {
        order.push("write");
        current = settings;
      },
    });
    register({
      plannerProvider: () => ({ provider: "openai", modelId: "gpt-4.1", supportsImageInput: true }),
      onPlannerModeChanged: () => {
        order.push("apply");
      },
    });
    const enabled = await invoke(COMPUTER_USE_SETTINGS_SET, { visualPlannerEnabled: true, visualPlannerConsent: CONSENT });
    expect(enabled.status).toBe(true);
    expect(order).toEqual(["apply", "write"]);
    setComputerUseSettingsStore(null);
  });
});

describe("T02: the backend installation is a managed component", () => {
  beforeEach(() => {
    handlers.clear();
    ensureHostedAiEnabled.mockReset();
  });

  it("status and uninstall reach the installer without the AI gate — revoking a backend is a local control", async () => {
    ensureHostedAiEnabled.mockImplementation(() => new Promise<boolean>(() => undefined));
    const backendInstallStatus = vi.fn(async () => ({
      state: "installed",
      backendVersion: "0.1.0",
      lockDigest: "a".repeat(64),
      runtimeRoot: "/userData/computer-use/backend/0.1.0-aaaaaaaaaaaa",
      identity: "verified",
    }));
    const uninstallBackend = vi.fn(async () => ({ removed: true, backendVersion: "0.1.0" }));
    register({ backendInstallStatus, uninstallBackend } as never);

    const status = await invoke(COMPUTER_USE_BACKEND_STATUS, {});
    expect(status.status).toBe(true);
    expect(status.data).toMatchObject({ state: "installed", identity: "verified", backendVersion: "0.1.0" });

    const removed = await invoke(COMPUTER_USE_BACKEND_UNINSTALL, {});
    expect(removed.status).toBe(true);
    expect(removed.data).toEqual({ removed: true, backendVersion: "0.1.0" });
    // The gate is stalled on purpose: neither call awaited it.
    expect(ensureHostedAiEnabled).not.toHaveBeenCalled();
  });

  it("uninstall is refused while an install operation is in progress", async () => {
    register({
      uninstallBackend: vi.fn(async () => {
        throw new Error("busy");
      }),
    } as never);
    const removed = await invoke(COMPUTER_USE_BACKEND_UNINSTALL, {});
    expect(removed.status).toBe(false);
  });
});

describe("T08: trace management IPC channels", () => {
  beforeEach(() => {
    handlers.clear();
    ensureHostedAiEnabled.mockReset();
  });

  it("lists, exports with reviewed consent, and prunes traces without awaiting the AI gate", async () => {
    ensureHostedAiEnabled.mockImplementation(() => new Promise<boolean>(() => undefined));
    const listTraces = vi.fn(async () => [{ schemaVersion: 1, traceId: "tr-1" }]);
    const exportReviewedTrace = vi.fn(async (input: { traceId: string; reviewedConsent: boolean }) => ({
      schemaVersion: 1,
      traceId: input.traceId,
      target: { consent: input.reviewedConsent },
    }));
    const pruneTraces = vi.fn(async () => ({ removedIds: ["tr-old"], retainedBytes: 128 }));
    register({ listTraces, exportReviewedTrace, pruneTraces } as never);

    expect((await invoke(COMPUTER_USE_TRACES_LIST, {})).status).toBe(true);
    const exported = await invoke(COMPUTER_USE_TRACES_EXPORT, { traceId: "tr-1", reviewedConsent: true });
    expect(exported.status).toBe(true);
    expect(exportReviewedTrace).toHaveBeenCalledWith({ traceId: "tr-1", reviewedConsent: true });
    expect((await invoke(COMPUTER_USE_TRACES_PRUNE, {})).status).toBe(true);
    expect(ensureHostedAiEnabled).not.toHaveBeenCalled();

    // Path traversal traceId is rejected by the IPC schema before reaching the store.
    const bad = await invoke(COMPUTER_USE_TRACES_EXPORT, { traceId: "../secret", reviewedConsent: true });
    expect(bad.status).toBe(false);
  });
});
