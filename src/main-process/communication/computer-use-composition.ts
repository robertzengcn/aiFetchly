/**
 * Computer Use composition root (design §10.1, §14.2; T01).
 *
 * Builds the ONE authoritative supervisor with the real services — lease,
 * target store, authorization, task authority, stop-hotkey controller, safety
 * checks — over the backend-resolving desktop adapter, and adapts it to the
 * IPC dependency surface. Sessions fail closed with `backend_unavailable`
 * until T02's installed-artifact resolver returns a qualified backend; the
 * supervisor, IPC and safety controls are real from day one.
 *
 * Readiness is DERIVED from the local runtime module's measured statuses and
 * refreshed asynchronously (the IPC seam is synchronous). This module imports
 * Electron directly and is covered through the Electron-free pieces it
 * composes (ComputerUseBackendResolution, the supervisor suites).
 */
import * as electron from "electron";
import { app, BrowserWindow } from "electron";
import { ComputerUseSupervisor } from "@/service/computerUse/ComputerUseSupervisor";
import { ComputerUseLeaseService } from "@/service/computerUse/ComputerUseLeaseService";
import { ComputerUseTargetStore } from "@/service/computerUse/ComputerUseTargetStore";
import { ComputerUseActionAuthorization } from "@/service/computerUse/ComputerUseActionAuthorization";
import { ComputerUseTaskAuthority } from "@/service/computerUse/ComputerUseTaskAuthority";
import { ComputerUseStopHotkeyService } from "@/service/computerUse/ComputerUseStopHotkeyService";
import { ComputerUseSafetyService } from "@/service/computerUse/ComputerUseSafetyService";
import type { CaptureToExecutorTransform } from "@/service/computerUse/ComputerUseCoordinateTransforms";
import {
  ComputerUseElevationService,
  type IntegrityQueryProvider,
} from "@/service/computerUse/ComputerUseElevationService";
import {
  createBackendOwnershipManager,
  deriveCapabilitiesSnapshot,
  deriveGroundingReadiness,
  excludeOwnWindows,
  type DesktopBackendResolver,
} from "@/service/computerUse/ComputerUseBackendResolution";
import { evaluateVisualPlannerEnable } from "@/service/computerUse/ComputerUsePlannerConsent";
import {
  buildVisualPlannerImageArtifacts,
  createComputerUseSessionAuthority,
  evaluateObservationAttachment,
  type ComputerUseSessionAuthority,
} from "@/service/computerUse/ComputerUseSessionAuthority";
import {
  bindStopHotkeyToSetting,
  createAutomationAuthorityWatch,
  type AutomationAuthorityWatch,
} from "@/service/computerUse/ComputerUseAuthorityControls";
import { isAiEnabled } from "@/service/AiFeatureGate";
import { setComputerUseHostToolDeps } from "@/service/computerUse/ComputerUseHostTools";
import {
  createSessionLifecycleHooks,
  createTargetWindowWatcher,
  type ComputerUseLifecycleHooks,
  type TargetWindowWatcher,
} from "@/service/computerUse/ComputerUseLifecycleHooks";
import { ComputerUseMeasurementService } from "@/service/computerUse/ComputerUseMeasurementService";
import { ComputerUseVisionFallbackService } from "@/service/computerUse/ComputerUseVisionFallbackService";
import { createGroundingWorkerProcessFactory } from "@/main-process/communication/computer-use-grounding-worker";
import type { GroundingWorkerFactory } from "@/service/computerUse/ComputerUseGroundingClient";
import {
  derivePermissionState,
  evaluatePermission,
  type ComputerUsePermissionState,
} from "@/service/computerUse/ComputerUsePermissions";
import type { ComputerUseHistory } from "@/service/computerUse/ComputerUseHistory";
import type {
  BackendInspectState,
  ComputerUseBackendInstaller,
} from "@/service/computerUse/ComputerUseBackendInstaller";
import type { ComputerUseSettingsStore } from "@/main-process/communication/computer-use-ipc";
import {
  ComputerUseError,
  type ComputerUseDesktopAdapter,
  type ComputerUseObservation,
  type ComputerUsePlannerMode,
  type ComputerUseRect,
  type ComputerUseSessionSummary,
  type ComputerUseSettings,
  type ComputerUseWindowInfo,
  type GroundingReadiness,
} from "@/entityTypes/computerUseTypes";
import {
  LOCAL_AI_MODEL_RUNTIME_IDS,
  type LocalAiRuntimeId,
  type ResolvedLocalAiRuntime,
} from "@/entityTypes/localAiRuntimeTypes";
import type { LocalAiRuntimeModule as ModuleType } from "@/modules/LocalAiRuntimeModule";

const GROUNDING_RUNTIME_ID = "grounding-onnxruntime";

export interface ComputerUseCompositionDeps {
  readonly runtimeModule: ModuleType;
  readonly settingsStore: ComputerUseSettingsStore;
  /**
   * T02: resolves the installed, pinned plugin backend into a desktop
   * adapter. Absent = no qualified backend → sessions fail closed.
   */
  readonly resolveBackend?: DesktopBackendResolver;
  /** The planner provider/model the user's chat is configured with (B14). */
  readonly plannerProvider?: () => { provider: string; modelId: string; supportsImageInput: boolean } | null;
  /** T08: sanitized session/action history (absent = history disabled). */
  readonly history?: ComputerUseHistory;
  /**
   * T02: the managed backend installer. Present = the backend can be
   * inspected and revoked; absent = no backend is installed in this build.
   */
  readonly backendInstaller?: ComputerUseBackendInstaller;
  /** T06: injectable grounding worker factory (defaults to utilityProcess). */
  readonly groundingWorkerFactory?: GroundingWorkerFactory;
}

/**
 * Until the backend's `process_integrity` tool is wired (T03), integrity is
 * unknown, which the elevation service treats as fail-closed everywhere.
 */
const conservativeIntegrity: IntegrityQueryProvider = {
  hostIntegrity: async () => "unknown",
  processIntegrity: async () => {
    throw new Error("process integrity is not probeable until the native backend is wired");
  },
};

export function createComputerUseComposition(deps: ComputerUseCompositionDeps): ComputerUseComposition {
  const settings = (): ComputerUseSettings => deps.settingsStore.read();
  /** The live session's target process, for elevation checks at dispatch. */
  const target = { processId: null as number | null };

  // The project's Electron shim narrows `app`/`BrowserWindow`; reach the
  // members this composition needs through a structural type, as other
  // main-process modules do with `getAllWindows() as BrowserWindow[]`.
  const metricsApi = app as unknown as { getAppMetrics?(): Array<{ pid: number }> };
  const windowsApi = BrowserWindow as unknown as {
    getAllWindows(): Array<{ isDestroyed(): boolean; getBounds(): { x: number; y: number; width: number; height: number } }>;
    getFocusedWindow(): unknown;
  };
  const screenApi = (electron as unknown as {
    screen?: {
      on(event: string, listener: (...args: unknown[]) => void): unknown;
      dipToScreenRect?(
        win: unknown,
        rect: { x: number; y: number; width: number; height: number }
      ): { x: number; y: number; width: number; height: number };
    };
  }).screen;
  const ownProcessIds = (): Set<number> =>
    new Set((metricsApi.getAppMetrics?.() ?? []).map((metric) => metric.pid));

  const sessionAuthority = createComputerUseSessionAuthority();
  // Keep a mutable ref so the stop-hotkey service can be constructed BEFORE
  // ComputerUseSafetyService and shared with both safety and supervisor.
  let stopSessionRef: (sessionId: string, reason: string) => Promise<ComputerUseSessionSummary> = async () => {
    throw new ComputerUseError("session_invalid", "Supervisor not initialized");
  };
  const stopHotkeyService = new ComputerUseStopHotkeyService({
    onStop: (sessionId): void => {
      void stopSessionRef(sessionId, "stop_hotkey").catch((error: unknown) =>
        console.error("[computer-use] stop hotkey failed:", error)
      );
    },
  });

  // Live reference to supervisor for safety's foreground and capture→executor geometry.
  let supervisorRef: ComputerUseSupervisor | null = null;
  const activeObservation = (sessionId?: string): ComputerUseObservation | null => {
    if (!supervisorRef) return null;
    if (sessionId) return supervisorRef.getCurrentObservation(sessionId);
    const live = supervisorRef
      .listSessions()
      .find((s) => s.state !== "STOPPED" && s.state !== "FAILED");
    return live ? supervisorRef.getCurrentObservation(live.sessionId) : null;
  };

  const safety = new ComputerUseSafetyService({
    ownWindowScreenRects: (): ComputerUseRect[] =>
      windowsApi
        .getAllWindows()
        .filter((window) => !window.isDestroyed())
        .map((window) => {
          const raw = window.getBounds();
          // Audit R04: convert DIP bounds into physical screen pixels when available.
          const rect = screenApi?.dipToScreenRect ? screenApi.dipToScreenRect(window, raw) : raw;
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        }),
    ownWindowFocused: (): boolean => windowsApi.getFocusedWindow() !== null,
    foregroundWindowId: (): string | null =>
      activeObservation()?.metadata.foregroundWindowId ?? null,
    captureToExecutorFor: (sessionId: string): CaptureToExecutorTransform | null => {
      const obs = activeObservation(sessionId);
      if (!obs) return null;
      const bounds = obs.metadata.targetBounds;
      if (bounds.width <= 0 || bounds.height <= 0) return null;
      return {
        scaleX: 1,
        scaleY: 1,
        originX: bounds.x,
        originY: bounds.y,
      };
    },
    targetProcessId: (): number | null => target.processId,
    elevation: new ComputerUseElevationService(conservativeIntegrity),
    stopHotkey: stopHotkeyService,
    ownProcessIds: ownProcessIds(),
  });

  // T08: every lifecycle transition is mirrored into sanitized history.
  const record = (promise: Promise<ComputerUseSessionSummary>, reason?: string): Promise<ComputerUseSessionSummary> =>
    promise.then((summary) => {
      void deps.history?.sessionChanged(summary, reason);
      return summary;
    });
  const livePermissions = () : ComputerUsePermissionState =>
    derivePermissionState({
      settings: settings(),
      aiEnabled: isAiEnabled(),
      provider: deps.plannerProvider?.() ?? null,
    });
  const effectivePlannerMode = (): ComputerUsePlannerMode => {
    const current = settings();
    return current.visualPlannerEnabled &&
      evaluateVisualPlannerEnable(current.visualPlannerConsent, deps.plannerProvider?.() ?? null).ok
      ? "visual"
      : "local_only";
  };

  const backendOwnership = createBackendOwnershipManager(
    deps.resolveBackend ?? (async (): Promise<ComputerUseDesktopAdapter | null> => null)
  );
  const adapter = backendOwnership.sessionAdapter;
  const supervisor: ComputerUseSupervisor = new ComputerUseSupervisor({
    adapter,
    lease: new ComputerUseLeaseService(),
    targetStore: new ComputerUseTargetStore(),
    authorization: new ComputerUseActionAuthorization(),
    taskAuthority: new ComputerUseTaskAuthority(),
    safety,
    // Audit R02/R04: enforce live capture/input authority on every observe/dispatch.
    assertAuthority: (capability): void => {
      const verdict = evaluatePermission(livePermissions(), capability === "capture" ? "observe" : "act");
      if (!verdict.ok) {
        throw new ComputerUseError(
          verdict.code ?? "permission_denied",
          verdict.reason ?? "Operation is not permitted"
        );
      }
    },
    // T06/D07: the session's grounding model + ONNX runtime are leased for its
    // lifetime through the runtime module's coordinator, so an upgrade or a
    // probe can never replace a version a live session is using.
    visionLeases: {
      acquire: (input) =>
        deps.runtimeModule.acquireVisionLease({
          sessionId: input.sessionId,
          modelRuntimeId: input.modelRuntimeId as LocalAiRuntimeId,
        }),
      release: (sessionId) => deps.runtimeModule.releaseVisionLease(sessionId),
    },
    stopController: bindStopHotkeyToSetting({
      service: stopHotkeyService,
      // Audit D03: the LATEST saved shortcut is used at every session start,
      // so a change made to resolve a registration conflict applies without
      // restarting; an active session keeps its working registration.
      getAccelerator: () => settings().stopHotkey,
    }),
  });
  supervisorRef = supervisor;

  // T06: live local-vision fallback wired to the supervisor, runtime module,
  // and worker-failed lifecycle handler.
  let notifyWorkerFailed: () => void = () => undefined;
  const visionFallback = new ComputerUseVisionFallbackService({
    supervisor,
    workerFactory: deps.groundingWorkerFactory ?? createGroundingWorkerProcessFactory(),
    resolveModel: (runtimeId): Promise<ResolvedLocalAiRuntime | null> => deps.runtimeModule.resolveForUse(runtimeId),
    resolveRuntime: (): Promise<ResolvedLocalAiRuntime | null> => deps.runtimeModule.resolveForUse(GROUNDING_RUNTIME_ID),
    onWorkerFailed: (): void => notifyWorkerFailed(),
  });

  // Audit R04: ONE unified host-owned session service shared by renderer IPC and public tools.
  const startOwnedSession = async (input: { targetWindowId: string }): Promise<ComputerUseSessionSummary> => {
    const verdict = evaluatePermission(livePermissions(), "observe");
    if (!verdict.ok) {
      throw new ComputerUseError(verdict.code ?? "ai_disabled", verdict.reason ?? "Capture is disabled");
    }
    const current = settings();
    const summary = await supervisor.startSession({
      targetWindowId: input.targetWindowId,
      plannerMode: effectivePlannerMode(),
      groundingModelRuntimeId: current.groundingModelRuntimeId,
    });
    target.processId = summary.targetWindow?.processId ?? null;
    void deps.history?.sessionStarted(summary, supervisor.getVisionLease(summary.sessionId));
    return summary;
  };
  const stopOwnedSession = (sessionId: string, reason = "user_request"): Promise<ComputerUseSessionSummary> =>
    record(supervisor.stopSession(sessionId), reason).then((summary) => {
      visionFallback.cancelForGeneration(summary.generation);
      target.processId = null;
      sessionAuthority.clearSession(sessionId);
      return summary;
    });
  stopSessionRef = stopOwnedSession;

  const pauseOwnedSession = (
    sessionId: string,
    reason: "user_request" | "human_input" | "focus_change" | "handoff" = "user_request"
  ): Promise<ComputerUseSessionSummary> =>
    record(supervisor.pauseSession(sessionId, reason), reason).then((summary) => {
      visionFallback.cancelForGeneration(summary.generation);
      return summary;
    });

  const resumeOwnedSession = async (sessionId: string): Promise<ComputerUseSessionSummary> => {
    const verdict = evaluatePermission(livePermissions(), "observe");
    if (!verdict.ok) {
      throw new ComputerUseError(verdict.code ?? "ai_disabled", verdict.reason ?? "Capture is disabled");
    }
    // Sync effective planner mode before resuming so any consent/provider drift takes effect immediately.
    const desiredMode = effectivePlannerMode();
    const currentSummary = supervisor.getSummary(sessionId);
    if (currentSummary.plannerMode !== desiredMode) {
      supervisor.setPlannerMode(sessionId, desiredMode);
    }
    return record(supervisor.resumeSession(sessionId), "user_resume");
  };

  const observeOwnedSession = async (sessionId: string): Promise<ComputerUseObservation> => {
    const raw = await supervisor.observe(sessionId);
    const summary = supervisor.getSummary(sessionId);
    const decision = evaluateObservationAttachment({
      settings: settings(),
      provider: deps.plannerProvider?.() ?? null,
      aiEnabled: isAiEnabled(),
      sessionPlannerMode: summary.plannerMode,
      sessionState: summary.state,
      observation: raw,
    });
    return {
      ...raw,
      metadata: {
        ...raw.metadata,
        plannerMode: decision.plannerMode,
        plannerImageAttached: decision.plannerImageAttached,
      },
    };
  };

  // Audit D02: authority governs automation, not the Stop control. When AI
  // authority is withdrawn mid-session the session is revoked (stopped);
  // it never resumes automatically when authority returns.
  const authorityWatch = createAutomationAuthorityWatch({
    isAuthorized: () => isAiEnabled(),
    activeSessionIds: () =>
      supervisor
        .listSessions()
        .filter((session) => session.state !== "STOPPED" && session.state !== "FAILED")
        .map((session) => session.sessionId),
    stopSession: (sessionId) => stopOwnedSession(sessionId, "authority_revoked"),
    onRevokeError: (sessionId, error) =>
      console.error(`[computer-use] could not revoke session ${sessionId}:`, error),
  });
  authorityWatch.start();

  // Readiness snapshot: the IPC seam is synchronous, so statuses are measured
  // asynchronously and served from the last snapshot.
  const readiness = {
    value: "not_installed" as GroundingReadiness,
    provider: null as string | null,
    readyModels: new Set<string>(),
    refresh: async (): Promise<void> => {
      try {
        const selected = settings().groundingModelRuntimeId;
        const runtime = await deps.runtimeModule.getStatus(GROUNDING_RUNTIME_ID);
        const model = selected ? await deps.runtimeModule.getStatus(selected as never) : null;
        readiness.value = deriveGroundingReadiness({
          platform: process.platform,
          runtime,
          model,
          selectedModelId: selected,
        });
        const resolvedRuntime =
          readiness.value === "ready"
            ? await deps.runtimeModule.resolveForUse(GROUNDING_RUNTIME_ID).catch(() => null)
            : null;
        const declaredProviders = resolvedRuntime?.manifest?.executionProviders;
        readiness.provider =
          readiness.value === "ready"
            ? (declaredProviders && declaredProviders.length > 0 ? declaredProviders[0] : "cpu")
            : null;
        readiness.readyModels.clear();
        for (const id of LOCAL_AI_MODEL_RUNTIME_IDS) {
          const status = await deps.runtimeModule.getStatus(id);
          if (status.state === "ready") readiness.readyModels.add(id);
        }
      } catch (error) {
        readiness.value = process.platform === "win32" ? "not_installed" : "unsupported_target";
        readiness.provider = null;
        console.warn("[computer-use] readiness refresh failed:", error);
      }
    },
  };
  void readiness.refresh();
  // T08: sessions that were live when the app went away are reported as
  // interrupted; nothing is ever replayed.
  void deps.history
    ?.reconcileAfterRestart()
    .then((interrupted) => {
      if (interrupted.length > 0) {
        console.warn(`[computer-use] ${interrupted.length} session(s) interrupted by the previous exit were marked INTERRUPTED (no replay)`);
      }
    })
    .catch(() => undefined);

  // T01b/R04/R05: the nine public tools run through the SAME host-owned session
  // service and derive capabilities from live negotiated backend readiness + permissions.
  setComputerUseHostToolDeps({
    capabilities: () =>
      deriveCapabilitiesSnapshot({
        platform: process.platform,
        negotiated: backendOwnership.lastCapabilities(),
        groundingReadiness: readiness.value,
        groundingProvider: readiness.provider,
        plannerMode: effectivePlannerMode(),
        permissions: livePermissions(),
      }),
    startSession: (input) => startOwnedSession({ targetWindowId: input.targetWindowId }),
    stopSession: (sessionId) => stopOwnedSession(sessionId, "tool_stop"),
    pauseSession: (sessionId) => pauseOwnedSession(sessionId, "handoff"),
    resumeSession: (sessionId) => resumeOwnedSession(sessionId),
    observe: (sessionId) => observeOwnedSession(sessionId),
    currentObservation: (sessionId) => supervisor.getCurrentObservation(sessionId),
    registerAccessibilityTarget: (sessionId, observationId, capturePoint, region) =>
      supervisor.registerAccessibilityTarget(sessionId, observationId, capturePoint, region),
    findWithVision: (sessionId, observationId, targetDescription) =>
      visionFallback.findWithVision(sessionId, observationId, targetDescription),
    dispatch: (sessionId, request, actionClass) =>
      supervisor.dispatch(sessionId, request, actionClass).then((outcome) => {
        // Only the action KIND is recorded — never handles, text or points.
        void deps.history?.actionCompleted(sessionId, outcome, { actionKind: request.actionKind }, actionClass);
        return outcome;
      }),
    permissions: livePermissions,
    assertTrustedStart: (windowId, ctx) => sessionAuthority.assertWindowSelected(windowId, ctx?.conversationId),
    onSessionStarted: (summary, ctx) => sessionAuthority.bindSessionOwner(summary.sessionId, ctx?.conversationId),
    assertSessionOwner: (sessionId, ctx) => sessionAuthority.assertSessionOwner(sessionId, ctx?.conversationId),
    assertHandoffConfirmed: (sessionId) => sessionAuthority.assertHandoffConfirmed(sessionId),
    onSessionStopped: (sessionId) => sessionAuthority.clearSession(sessionId),
    buildVisualArtifacts: (sessionId, observation) => {
      const summary = supervisor.getSummary(sessionId);
      return buildVisualPlannerImageArtifacts({
        settings: settings(),
        provider: deps.plannerProvider?.() ?? null,
        aiEnabled: isAiEnabled(),
        sessionPlannerMode: summary.plannerMode,
        sessionState: summary.state,
        observation,
      }).artifacts;
    },
  });

  // T03: OS and application events reach every active session. Electron's
  // shim narrows app/powerMonitor/screen; reach the event APIs structurally.
  // T08: every lifecycle transition is mirrored into sanitized history
  // (see `record` above).
  const measurements = new ComputerUseMeasurementService();
  const lifecycle = createSessionLifecycleHooks({
    activeSessions: () =>
      supervisor
        .listSessions()
        .filter((session) => session.state !== "STOPPED" && session.state !== "FAILED")
        .map((session) => ({ sessionId: session.sessionId, targetWindowId: session.targetWindow?.windowId ?? null })),
    stopSession: (sessionId) => stopOwnedSession(sessionId, "lifecycle_stop"),
    pauseSession: (sessionId, reason) => pauseOwnedSession(sessionId, reason),
    onBackendInvalidated: () => backendOwnership.invalidate(),
    onError: (sessionId, event, error) =>
      console.error(`[computer-use] lifecycle ${event} failed for ${sessionId}:`, error),
  });
  notifyWorkerFailed = (): void => {
    void lifecycle.handle("worker-failed");
  };
  // T03/R03: stop any active session whose target window disappears.
  const targetWatcher = createTargetWindowWatcher({
    activeSessions: () =>
      supervisor
        .listSessions()
        .filter((session) => session.state !== "STOPPED" && session.state !== "FAILED")
        .map((session) => ({ sessionId: session.sessionId, targetWindowId: session.targetWindow?.windowId ?? null })),
    listWindows: () => backendOwnership.discoverWindows(),
    onTargetClosed: (windowId) => lifecycle.handle("target-closed", { windowId }),
  });
  targetWatcher.start();
  type EventSource = { on(event: string, listener: (...args: unknown[]) => void): unknown };
  const appEvents = app as unknown as EventSource & { once(event: string, listener: () => void): unknown };
  const powerMonitor = (electron as unknown as { powerMonitor?: EventSource }).powerMonitor;
  appEvents.once("will-quit", () => {
    targetWatcher.stop();
    void visionFallback.dispose();
    void lifecycle.handle("quit");
  });
  powerMonitor?.on("suspend", () => void lifecycle.handle("suspend"));
  powerMonitor?.on("resume", () => void lifecycle.handle("resume"));
  powerMonitor?.on("lock-screen", () => void lifecycle.handle("lock"));
  powerMonitor?.on("unlock-screen", () => void lifecycle.handle("unlock"));
  for (const event of ["display-metrics-changed", "display-added", "display-removed"]) {
    screenApi?.on(event, () => void lifecycle.handle("display-change"));
  }
  // An AiFetchly window taking focus means the target lost it.
  appEvents.on("browser-window-focus", () => void lifecycle.handle("focus-change"));

  return {
    supervisor,
    readiness,
    authorityWatch,
    lifecycle,
    targetWatcher,
    measurements,
    sessionAuthority,
    /** T05/R04: apply a planner toggle to any live session (including PAUSED/HANDOFF/OBSERVING). */
    setPlannerMode: (sessionId: string, mode: "visual" | "local_only"): void => {
      supervisor.setPlannerMode(sessionId, mode);
    },
    /** Renderer IPC start: user explicitly picked the window in UI, then runs shared start. */
    startSession: async (input: { targetWindowId: string }): Promise<ComputerUseSessionSummary> => {
      sessionAuthority.recordUserWindowSelection(input.targetWindowId);
      return startOwnedSession(input);
    },
    /** Stop with the reason mirrored into history (user / hotkey / authority). */
    stopSession: (sessionId: string, reason = "user_request"): Promise<ComputerUseSessionSummary> =>
      stopOwnedSession(sessionId, reason),
    pauseSession: (
      sessionId: string,
      reason: "user_request" | "human_input" | "focus_change" | "handoff" = "user_request"
    ): Promise<ComputerUseSessionSummary> => pauseOwnedSession(sessionId, reason),
    /** Renderer IPC resume: user explicitly confirmed resuming from handoff/pause. */
    resumeSession: (sessionId: string): Promise<ComputerUseSessionSummary> => {
      sessionAuthority.confirmHandoffResolved(sessionId);
      return resumeOwnedSession(sessionId);
    },
    /** Windows the user may target: AiFetchly's own windows are never offered. */
    listWindows: async (): Promise<ComputerUseWindowInfo[]> => {
      void readiness.refresh();
      const windows = await backendOwnership.discoverWindows();
      return excludeOwnWindows(windows, ownProcessIds());
    },
    /** Audit R03: invalidate discovery/backend state on install or withdrawal. */
    invalidateBackend: (): Promise<void> => backendOwnership.invalidate(),
    /** T02: what the managed backend installation looks like right now. */
    backendInstallStatus: async (): Promise<BackendInspectState> =>
      deps.backendInstaller ? deps.backendInstaller.inspect() : { state: "not_installed" },
    /** T02: revoke the backend — sessions and the process stop BEFORE any file is removed. */
    uninstallBackend: async (): Promise<{ removed: boolean; backendVersion?: string }> => {
      if (!deps.backendInstaller) return { removed: false };
      const result = await deps.backendInstaller.uninstall({
        beforeRemove: async () => {
          // The lifecycle policy stops every active session (disposing the
          // bound backend process) and then invalidates the ownership state;
          // Windows keeps the files of a running process locked, so the owner
          // always lets go first.
          await lifecycle.handle("backend-uninstalled");
        },
      });
      void readiness.refresh();
      return result;
    },
    groundingReadiness: (): GroundingReadiness => {
      void readiness.refresh();
      return readiness.value;
    },
    isModelReady: (runtimeId: string): boolean => readiness.readyModels.has(runtimeId),
  };
}

export interface ComputerUseComposition {
  readonly supervisor: ComputerUseSupervisor;
  readonly readiness: {
    readonly value: GroundingReadiness;
    readonly readyModels: Set<string>;
    refresh(): Promise<void>;
  };
  readonly authorityWatch: AutomationAuthorityWatch;
  readonly lifecycle: ComputerUseLifecycleHooks;
  readonly targetWatcher: TargetWindowWatcher;
  readonly measurements: ComputerUseMeasurementService;
  readonly sessionAuthority: ComputerUseSessionAuthority;
  setPlannerMode(sessionId: string, mode: "visual" | "local_only"): void;
  startSession(input: { readonly targetWindowId: string }): Promise<ComputerUseSessionSummary>;
  stopSession(sessionId: string, reason?: string): Promise<ComputerUseSessionSummary>;
  pauseSession(
    sessionId: string,
    reason?: "user_request" | "human_input" | "focus_change" | "handoff"
  ): Promise<ComputerUseSessionSummary>;
  resumeSession(sessionId: string): Promise<ComputerUseSessionSummary>;
  listWindows(): Promise<ComputerUseWindowInfo[]>;
  invalidateBackend(): Promise<void>;
  backendInstallStatus(): Promise<BackendInspectState>;
  uninstallBackend(): Promise<{ removed: boolean; backendVersion?: string }>;
  groundingReadiness(): GroundingReadiness;
  isModelReady(runtimeId: string): boolean;
}
