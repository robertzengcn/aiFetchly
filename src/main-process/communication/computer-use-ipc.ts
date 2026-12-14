/**
 * Computer Use IPC (design §3.2, mandatory AI-gate rule).
 *
 * Every session-serving channel is AI-gated via registerAiValidatedHandler:
 * the USER_AI_ENABLED check runs before parsing, capture, or inference
 * (CU-PERM-01). Settings and readiness are component-management channels
 * and use registerValidatedHandler.
 *
 * Until the plugin repository ships a qualified Windows backend, the
 * desktop adapter fails closed with `backend_unavailable` — the supervisor,
 * lease, hotkey, and safety logic is still fully wired and exercised.
 */
import { ipcMain } from "electron";
import {
  COMPUTER_USE_GROUNDING_READINESS,
  COMPUTER_USE_LIST_WINDOWS,
  COMPUTER_USE_SESSION_PAUSE,
  COMPUTER_USE_SESSION_RESUME,
  COMPUTER_USE_SESSION_START,
  COMPUTER_USE_SESSION_STOP,
  COMPUTER_USE_SETTINGS_GET,
  COMPUTER_USE_SETTINGS_SET,
  COMPUTER_USE_STATUS,
  COMPUTER_USE_VALIDATE_HOTKEY,
  COMPUTER_USE_BACKEND_STATUS,
  COMPUTER_USE_BACKEND_UNINSTALL,
  COMPUTER_USE_TRACES_LIST,
  COMPUTER_USE_TRACES_EXPORT,
  COMPUTER_USE_TRACES_PRUNE,
} from "@/config/channellist";
import { log } from "@/modules/Logger";
import {
  registerAiValidatedHandler,
  registerValidatedHandler,
} from "@/main-process/communication/_shared/registerValidatedHandler";
import {
  computerUseSessionControlInputSchema,
  computerUseSessionPauseInputSchema,
  computerUseSessionResumeInputSchema,
  computerUseSessionStartInputSchema,
  computerUseSettingsInputSchema,
  computerUseValidateHotkeyInputSchema,
} from "@/schemas/ipc/computerUse";
import {
  ComputerUseError,
  type ComputerUseSettings,
  type ComputerUseSessionSummary,
  type GroundingReadiness,
  DEFAULT_COMPUTER_USE_SETTINGS,
} from "@/entityTypes/computerUseTypes";
import {
  isValidStopHotkeyAccelerator,
} from "@/service/computerUse/ComputerUseStopHotkeyService";
import {
  applySettingsChange,
  type PlannerProviderInfo,
} from "@/service/computerUse/ComputerUsePlannerConsent";
import { z } from "zod";
import type { TraceManifestV1 } from "@/service/computerUse/ComputerUseTraceStore";

const noInputSchema = z.strictObject({});
const traceExportInputSchema = z.strictObject({
  traceId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/),
  reviewedConsent: z.boolean(),
});

type ComputerUseSettingsInput = z.infer<ReturnType<typeof computerUseSettingsInputSchema>>;

/** Settings persistence seam (Token store in production; injectable). */
export interface ComputerUseSettingsStore {
  read(): ComputerUseSettings;
  write(settings: ComputerUseSettings): void;
}

let settingsStore: ComputerUseSettingsStore | null = null;

/** Install the settings store (composition root); defaults otherwise. */
export function setComputerUseSettingsStore(store: ComputerUseSettingsStore | null): void {
  settingsStore = store;
}

function currentSettings(): ComputerUseSettings {
  try {
    return settingsStore?.read() ?? DEFAULT_COMPUTER_USE_SETTINGS;
  } catch (error) {
    log.warn(
      "[computer-use-ipc] settings read failed; using defaults:",
      error instanceof Error ? error.message : String(error)
    );
    return DEFAULT_COMPUTER_USE_SETTINGS;
  }
}

/**
 * Handlers throw ComputerUseError on failure; the shared dispatch wraps both
 * successes and failures into the CommonMessage envelope, so the error code
 * travels as the message for renderer-side localization.
 */
function unwrapCode(error: unknown): string {
  const code = error instanceof ComputerUseError ? error.code : "unknown_error";
  log.warn(
    `[computer-use-ipc] ${code}: ${error instanceof Error ? error.message : String(error)}`
  );
  if (error instanceof ComputerUseError) {
    // Re-throw with the stable code embedded for the envelope message.
    error.message = `computer_use.${error.code}`;
  }
  throw error;
}

/**
 * Register every Computer Use channel. The supervisor composition (real
 * desktop adapter, control strip, grounding worker) is supplied by the
 * caller; sessions fail closed with `backend_unavailable` until a qualified
 * plugin backend is installed.
 */
export function registerComputerUseIpcHandlers(deps: {
  listSessions: () => ComputerUseSessionSummary[];
  startSession: (
    input: z.infer<ReturnType<typeof computerUseSessionStartInputSchema>>
  ) => Promise<ComputerUseSessionSummary>;
  stopSession: (sessionId: string) => Promise<ComputerUseSessionSummary>;
  pauseSession: (
    sessionId: string,
    reason?: "user_request" | "human_input" | "focus_change" | "handoff"
  ) => Promise<ComputerUseSessionSummary>;
  resumeSession: (sessionId: string) => Promise<ComputerUseSessionSummary>;
  listWindows: () => Promise<
    import("@/entityTypes/computerUseTypes").ComputerUseWindowInfo[]
  >;
  groundingReadiness: () => GroundingReadiness;
  /**
   * Audit B14: the planner provider/model the user's chat is configured
   * with (null/absent = none configured, so the visual planner stays off).
   */
  plannerProvider?: () => PlannerProviderInfo | null;
  /** Audit B14: whether a grounding model runtime id is installed+compatible. */
  isModelReady?: (runtimeId: string) => boolean;
  /**
   * T05: the visual planner was toggled while sessions exist; every active
   * session must switch mode so the change applies by its next observation.
   */
  onPlannerModeChanged?: (sessionId: string, mode: "visual" | "local_only") => void;
  /**
   * T02: the managed Windows backend installation. Status and revoke are
   * component-management controls: they never depend on the AI gate, so a
   * user can always see and remove an installed backend.
   */
  backendInstallStatus?: () => Promise<{
    readonly state: "not_installed" | "corrupted" | "installed";
    readonly backendVersion?: string;
    readonly lockDigest?: string;
    readonly runtimeRoot?: string;
    readonly identity?: "verified" | "mismatch";
    readonly detail?: string;
  }>;
  uninstallBackend?: () => Promise<{ readonly removed: boolean; readonly backendVersion?: string }>;
  /** T08: opt-in redacted trace listing, reviewed export, and pruning. */
  listTraces?: () => Promise<TraceManifestV1[]>;
  exportReviewedTrace?: (input: {
    readonly traceId: string;
    readonly reviewedConsent: boolean;
  }) => Promise<TraceManifestV1>;
  pruneTraces?: () => Promise<{ readonly removedIds: readonly string[]; readonly retainedBytes: number }>;
}): void {
  const modelChangeBlocked = (): boolean =>
    deps.listSessions().some(
      (session) =>
        session.state !== "STOPPED" && session.state !== "FAILED"
    );

  // Audit B14: reject an unusable stop-hotkey change before it is persisted.
  const assertStopHotkeyChange = (
    input: ComputerUseSettingsInput,
    next: ComputerUseSettings
  ): void => {
    if (input.stopHotkey === undefined) return;
    if (isValidStopHotkeyAccelerator(next.stopHotkey)) return;
    throw new ComputerUseError(
      "stop_hotkey_unavailable",
      "Stop hotkey must be an accelerator with at least two modifiers"
    );
  };

  // Audit R04: propagate a planner-mode change to active sessions before saving.
  const applyPlannerModeChange = (
    input: ComputerUseSettingsInput,
    previousSettings: ComputerUseSettings,
    next: ComputerUseSettings
  ): void => {
    const plannerChanged =
      (input.visualPlannerEnabled !== undefined &&
        input.visualPlannerEnabled !== previousSettings.visualPlannerEnabled) ||
      (input.visualPlannerConsent !== undefined &&
        input.visualPlannerConsent !== previousSettings.visualPlannerConsent);
    if (!plannerChanged) return;
    const mode = next.visualPlannerEnabled ? "visual" : "local_only";
    for (const session of deps.listSessions()) {
      if (session.state !== "STOPPED" && session.state !== "FAILED") {
        deps.onPlannerModeChanged?.(session.sessionId, mode);
      }
    }
  };
  // ---- AI-gated session channels (CU-PERM-01) ----
  registerAiValidatedHandler(
    COMPUTER_USE_SESSION_START,
    computerUseSessionStartInputSchema,
    async (input) => deps.startSession(input).catch(unwrapCode)
  );

  // ---- Safety controls (audit D02, CU-SESSION-04/08) ----
  // Stop, Pause and Take over are authenticated local controls, not AI
  // features: they must reach the supervisor while the AI gate is closed and
  // even when the entitlement reconciliation the AI wrapper awaits stalls.
  // Revoking automation on authority loss is the composition's authority
  // watch; starting or resuming capture/inference/input stays gated below.
  registerValidatedHandler(
    COMPUTER_USE_SESSION_STOP,
    computerUseSessionControlInputSchema,
    async (input) => deps.stopSession(input.sessionId).catch(unwrapCode)
  );

  registerValidatedHandler(
    COMPUTER_USE_SESSION_PAUSE,
    computerUseSessionPauseInputSchema,
    async (input) =>
      deps.pauseSession(input.sessionId, input.reason).catch(unwrapCode)
  );

  registerAiValidatedHandler(
    COMPUTER_USE_SESSION_RESUME,
    computerUseSessionResumeInputSchema,
    async (input) => deps.resumeSession(input.sessionId).catch(unwrapCode)
  );

  registerAiValidatedHandler(
    COMPUTER_USE_LIST_WINDOWS,
    () => noInputSchema,
    async () => deps.listWindows().catch(unwrapCode)
  );

  // ---- Component-management channels ----
  registerValidatedHandler(COMPUTER_USE_STATUS, () => noInputSchema, async () => ({
    sessions: deps.listSessions(),
    settings: currentSettings(),
  }));

  registerValidatedHandler(
    COMPUTER_USE_SETTINGS_GET,
    () => noInputSchema,
    async () => currentSettings()
  );

  registerValidatedHandler(
    COMPUTER_USE_SETTINGS_SET,
    computerUseSettingsInputSchema,
    async (input) => {
      // Audit B14: every change goes through the consent/rules module —
      // model selection must be qualified and unlocked, enabling the visual
      // planner requires current explicit consent with an image-capable
      // provider, disabling is always allowed.
      const previousSettings = currentSettings();
      const change = applySettingsChange(input, previousSettings, {
        provider: deps.plannerProvider?.() ?? null,
        sessionsActive: modelChangeBlocked(),
        isModelReady: (runtimeId) => deps.isModelReady?.(runtimeId) ?? false,
        now: Date.now,
      });
      if (!change.ok) {
        throw new ComputerUseError(change.code, change.reason);
      }
      const next = change.next;
      assertStopHotkeyChange(input, next);
      // Audit R04: apply planner mode changes to active sessions BEFORE saving
      // the new flag so settings never diverge ahead of live session state.
      applyPlannerModeChange(input, previousSettings, next);
      settingsStore?.write(next);
      return next;
    }
  );

  registerValidatedHandler(
    COMPUTER_USE_VALIDATE_HOTKEY,
    computerUseValidateHotkeyInputSchema,
    async (input) => ({
      valid: isValidStopHotkeyAccelerator(input.accelerator),
    })
  );

  registerValidatedHandler(
    COMPUTER_USE_GROUNDING_READINESS,
    () => noInputSchema,
    async () => deps.groundingReadiness()
  );

  // T02: the backend installation is a managed component (status + revoke).
  if (deps.backendInstallStatus) {
    registerValidatedHandler(COMPUTER_USE_BACKEND_STATUS, () => noInputSchema, async () =>
      deps.backendInstallStatus!()
    );
  }
  if (deps.uninstallBackend) {
    registerValidatedHandler(COMPUTER_USE_BACKEND_UNINSTALL, () => noInputSchema, async () =>
      deps.uninstallBackend!()
    );
  }

  // T08: redacted, opt-in trace management (local diagnostics, not AI-gated).
  if (deps.listTraces) {
    registerValidatedHandler(COMPUTER_USE_TRACES_LIST, () => noInputSchema, async () =>
      deps.listTraces!()
    );
  }
  if (deps.exportReviewedTrace) {
    registerValidatedHandler(
      COMPUTER_USE_TRACES_EXPORT,
      () => traceExportInputSchema,
      async (input) => deps.exportReviewedTrace!(input).catch(unwrapCode)
    );
  }
  if (deps.pruneTraces) {
    registerValidatedHandler(COMPUTER_USE_TRACES_PRUNE, () => noInputSchema, async () =>
      deps.pruneTraces!()
    );
  }

  // Keep ipcMain referenced for future event pushes (control strip state).
  void ipcMain;
}
