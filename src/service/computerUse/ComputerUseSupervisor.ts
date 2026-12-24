/**
 * ComputerUseSupervisor — the single authoritative task loop owner
 * (design §10, PRD D-07/D-18).
 *
 * The supervisor owns the session state machine, the desktop lease, session
 * generations, serialized input dispatch, stop/revoke semantics, and the
 * safety pre-dispatch checks. Adapters are stateless with respect to
 * authority; no plugin or adapter process can authorize input.
 *
 * Audit fixes (docs/prd/computer-use-aifetchly-audit-todo-2026-10-12.md):
 *  A01 dispatch revalidates generation/state after EVERY await boundary;
 *  A02 stop is terminal per generation — late continuations cannot revive a
 *     stopped session, and pause accepts active work;
 *  A03 consequential/confirmation-required classes need a current-task
 *     approval from the host-owned ComputerUseTaskAuthority;
 *  A04 handles are session/observation-bound, points must match the host
 *     target, and each observation serves at most one dispatch;
 *  A05 safety + stop hotkey are mandatory; a pre-start safety gate runs
 *     before the lease is kept;
 *  A06 stop cleanup is deadline-bounded and failure-tolerant;
 *  A08 absent verification reports uncertain, every branch restores state,
 *     and every attempt is appended to the action log.
 */
import { randomUUID } from "crypto";
import {
  ComputerUseError,
  type ComputerUseActionAuthorizationLike,
  type ComputerUseActionOutcome,
  type ComputerUseActionRecord,
  type ComputerUseActionRequest,
  type ComputerUseDesktopAdapter,
  type ComputerUseObservation,
  type ComputerUseObserveContext,
  type ComputerUsePlannerMode,
  type ComputerUseRect as ComputerUseRectLike,
  type ComputerUseResolvedTarget,
  type ComputerUseResolvedTargetBinding,
  type ComputerUseSafetyController,
  type ComputerUseSessionGeneration,
  type ComputerUseSessionState,
  type ComputerUseSessionSummary,
  type ComputerUseStopController,
  type ComputerUseUiElement,
  type ComputerUseWindowInfo,
  type GroundingResult,
} from "@/entityTypes/computerUseTypes";
import { ComputerUseTargetStore } from "@/service/computerUse/ComputerUseTargetStore";
import { ComputerUseLeaseService } from "@/service/computerUse/ComputerUseLeaseService";
import {
  ComputerUseActionAuthorization,
  hashActionRequest,
} from "@/service/computerUse/ComputerUseActionAuthorization";
import {
  ComputerUseTaskAuthority,
  type TaskApprovalRequest,
} from "@/service/computerUse/ComputerUseTaskAuthority";
import { mapNormalizedToCapture } from "@/service/computerUse/ComputerUseCoordinateTransforms";
import {
  actionClassRank,
  classifyActionClass,
  mergeActionClasses,
  type ActionClassificationContext,
} from "@/service/computerUse/ComputerUseActionClassifier";

/** Default target-handle lifetime (ms): observations go stale quickly. */
export const TARGET_TTL_MS = 10_000;

/** Deadline for adapter disposal during stop (audit A06: bounded cleanup). */
export const STOP_DISPOSE_TIMEOUT_MS = 2_000;
/** Deadlines for the other stop cleanup steps (audit B01: bounded teardown). */
export const STOP_RELEASE_INPUT_TIMEOUT_MS = 1_000;
export const STOP_UNREGISTER_TIMEOUT_MS = 1_000;

/** Tolerance (px) between a request point and the host-resolved target. */
const TARGET_POINT_TOLERANCE_PX = 1.0;

export interface ComputerUseSessionConfig {
  readonly targetWindowId: string;
  readonly plannerMode: ComputerUsePlannerMode;
  readonly groundingModelRuntimeId: string | null;
  /** T08: when true, auto-pause and revoke generation after every dispatched step. */
  readonly stepThrough?: boolean;
}

interface SessionRecord {
  readonly sessionId: string;
  /** Mutable only through `setPlannerMode` (T05), which revokes the generation. */
  config: ComputerUseSessionConfig;
  state: ComputerUseSessionState;
  generation: ComputerUseSessionGeneration;
  targetWindow: ComputerUseWindowInfo | null;
  /** Observation currency (audit A04): only the latest observation resolves. */
  currentObservationId: string | null;
  /** Capture expiry of the current observation; handles never outlive it. */
  currentObservationExpiresAt: number | null;
  /** Capture-space bounds of the current observation (audit F04). */
  currentObservationBounds: ComputerUseRectLike | null;
  /** The current observation itself (audit B03: element semantics at dispatch). */
  currentObservation: ComputerUseObservation | null;
  /** The one shared teardown of this session (audit B01); null once done. */
  teardown: Promise<ComputerUseSessionSummary> | null;
  /** T06/D07: vision resource versions leased for this session; released on teardown. */
  visionLease: ComputerUseVisionLease | null;
  startedAt: number;
  updatedAt: number;
  stopHotkey: string | null;
  /** Serialized dispatch chain: one action per observation cycle. */
  dispatchChain: Promise<void>;
  /**
   * Audit R05: caller-supplied action ids already used by this session;
   * an exact repeat is rejected so an action can never be dispatched twice.
   */
  readonly usedActionIds: Set<string>;
  /** Bounded recent action records for audit/trace. */
  readonly actionLog: ComputerUseActionRecord[];
}

/** Audit R05: a caller action id is a short opaque token, never free text. */
const CALLER_ACTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_REMEMBERED_ACTION_IDS = 1_000;

function callerActionId(value: string | undefined): string | null {
  return value !== undefined && CALLER_ACTION_ID_PATTERN.test(value) ? value : null;
}

/** One dispatch's accumulated context (audit trail + stage plumbing). */
interface DispatchContext {
  readonly record: SessionRecord;
  readonly request: ComputerUseActionRequest;
  readonly actionClass: ComputerUseActionRecord["actionClass"];
  readonly actionId: string;
  readonly generationAtDispatch: ComputerUseSessionGeneration;
  stateBeforeDispatch: ComputerUseSessionState;
  target: ComputerUseResolvedTarget | null;
  /** Audit R04/R05: the checked drag destination (safety + private mapping). */
  destinationTarget: ComputerUseResolvedTarget | null;
  grantIssuedAt: number;
}

/** Audit R05: the private handle → checked geometry binding sent with an action. */
function targetBinding(target: ComputerUseResolvedTarget | null): ComputerUseResolvedTargetBinding | undefined {
  return target
    ? {
        capturePoint: { x: target.capturePoint.x, y: target.capturePoint.y },
        region: { ...target.region },
        observationId: target.observationId,
      }
    : undefined;
}

export interface SupervisorDeps {
  readonly adapter: ComputerUseDesktopAdapter;
  readonly lease?: ComputerUseLeaseService;
  readonly targetStore?: ComputerUseTargetStore;
  readonly authorization?: ComputerUseActionAuthorizationLike;
  readonly stopController: ComputerUseStopController;
  /** Pre-dispatch safety checks (own-window, elevation, focus). Mandatory. */
  readonly safety: ComputerUseSafetyController;
  /** Current-task approval registry (audit A03). Defaults to a fresh one. */
  readonly taskAuthority?: ComputerUseTaskAuthority;
  /**
   * Tests construct supervisors without release-critical controls; the
   * production composition root must not set this flag (audit A05).
   */
  readonly allowWithoutSafetyControls?: boolean;
  /** Clock override for tests. */
  readonly now?: () => number;
  /**
   * T06/D07: version leases for the session's grounding model and its native
   * runtime. Held from session start until teardown so an upgrade or probe
   * can never replace a version a live session is using.
   */
  readonly visionLeases?: ComputerUseVisionLeaseDep;
  /**
   * Audit R02/R04: synchronous live authority check invoked before capture and
   * immediately before input dispatch (both pre-safety and post-safety).
   */
  readonly assertAuthority?: (capability: "capture" | "input") => void;
}

/** Versions of the vision resources a session has leased. */
export interface ComputerUseVisionLease {
  readonly modelRuntimeId: string;
  readonly modelVersion: string;
  readonly runtimeId: string;
  readonly runtimeVersion: string;
}

export interface ComputerUseVisionLeaseDep {
  /** Lease the model and its runtime for a session; null when either is unavailable. */
  acquire(input: { readonly sessionId: string; readonly modelRuntimeId: string }): Promise<Omit<ComputerUseVisionLease, "modelRuntimeId"> | null>;
  /** Release everything this session leased. Safe to call when nothing was leased. */
  release(sessionId: string): void;
}

const MAX_ACTIONS_PER_SESSION = 500;

export class ComputerUseSupervisor {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly adapter: ComputerUseDesktopAdapter;
  private readonly lease: ComputerUseLeaseService;
  private readonly targetStore: ComputerUseTargetStore;
  private readonly authorization: ComputerUseActionAuthorizationLike;
  private readonly stopController: ComputerUseStopController;
  private readonly safety: ComputerUseSafetyController;
  private readonly taskAuthority: ComputerUseTaskAuthority;
  private readonly visionLeases: ComputerUseVisionLeaseDep | undefined;
  private readonly assertAuthority: ((capability: "capture" | "input") => void) | undefined;
  private readonly now: () => number;

  constructor(deps: SupervisorDeps) {
    if (!deps.allowWithoutSafetyControls && (!deps.safety || !deps.stopController)) {
      throw new ComputerUseError(
        "session_state_invalid",
        "Computer Use requires safety controls and a stop hotkey controller in production"
      );
    }
    this.adapter = deps.adapter;
    this.lease = deps.lease ?? new ComputerUseLeaseService();
    this.targetStore = deps.targetStore ?? new ComputerUseTargetStore();
    this.authorization =
      deps.authorization ?? new ComputerUseActionAuthorization();
    this.stopController = deps.stopController;
    this.safety = deps.safety;
    this.taskAuthority =
      deps.taskAuthority ?? new ComputerUseTaskAuthority();
    this.visionLeases = deps.visionLeases;
    this.assertAuthority = deps.assertAuthority;
    this.now = deps.now ?? (() => Date.now());
  }

  /**
   * Start a session for an identified window (audit A05/R03): reserve a
   * cancellable STARTING session and acquire the desktop lease FIRST so
   * lifecycle/authority handlers can see and cancel pending startups, then
   * discover the target window, run pre-start safety, register the stop
   * hotkey, lease vision resources, and transition to READY. Any failure or
   * cancellation disposes the resolved backend and releases all resources.
   */
  async startSession(
    config: ComputerUseSessionConfig,
    sessionId = `cus_${randomUUID()}`
  ): Promise<ComputerUseSessionSummary> {
    const existing = [...this.sessions.values()].find(
      (session) => session.state !== "STOPPED" && session.state !== "FAILED"
    );
    if (existing) {
      throw new ComputerUseError(
        "desktop_busy",
        "A Computer Use session is already active"
      );
    }

    // Audit R03: acquire ownership and register a visible, cancellable
    // STARTING session BEFORE any async backend/safety/hotkey/vision calls.
    const startedAt = this.now();
    this.lease.acquire(sessionId, startedAt);
    const record: SessionRecord = {
      sessionId,
      config,
      state: "STARTING",
      generation: 1,
      targetWindow: null,
      currentObservationId: null,
      currentObservationExpiresAt: null,
      currentObservationBounds: null,
      currentObservation: null,
      teardown: null,
      visionLease: null,
      startedAt,
      updatedAt: startedAt,
      stopHotkey: null,
      dispatchChain: Promise.resolve(),
      usedActionIds: new Set<string>(),
      actionLog: [],
    };
    this.sessions.set(sessionId, record);

    const assertStillStarting = async (): Promise<void> => {
      if (record.state !== "STARTING" || record.generation !== 1) {
        if (record.teardown) {
          await record.teardown.catch(() => undefined);
        }
        throw new ComputerUseError(
          "session_invalid",
          "Session start was cancelled before becoming ready"
        );
      }
    };

    const failStart = async (
      error: unknown,
      acquired: { hotkey: string | null; visionLeased: boolean }
    ): Promise<never> => {
      if (record.state !== "STARTING" || record.generation !== 1) {
        // Cancelled by stopSession mid-start: clean up anything acquired after
        // teardown began, preserve STOPPED, and throw cancelled.
        if (acquired.visionLeased) {
          this.visionLeases?.release(sessionId);
        }
        if (acquired.hotkey !== null) {
          await this.raceDeadline(
            this.stopController.unregister(sessionId),
            STOP_UNREGISTER_TIMEOUT_MS
          ).catch(() => undefined);
        }
        if (record.teardown) {
          await record.teardown.catch(() => undefined);
        }
        throw new ComputerUseError(
          "session_invalid",
          "Session start was cancelled before becoming ready"
        );
      }
      record.state = "FAILED";
      record.updatedAt = this.now();
      if (acquired.visionLeased || record.visionLease) {
        this.visionLeases?.release(sessionId);
        record.visionLease = null;
      }
      if (acquired.hotkey !== null || record.stopHotkey !== null) {
        await this.raceDeadline(
          this.stopController.unregister(sessionId),
          STOP_UNREGISTER_TIMEOUT_MS
        ).catch(() => undefined);
        record.stopHotkey = null;
      }
      // Audit R03: failed startup must never leave a resolved backend open.
      await this.raceDeadline(
        this.adapter.dispose?.() ?? Promise.resolve(),
        STOP_DISPOSE_TIMEOUT_MS
      ).catch(() => undefined);
      this.lease.release(sessionId);
      throw error;
    };

    const acquired = { hotkey: null as string | null, visionLeased: false };
    try {
      const windows = await this.adapter.listWindows();
      await assertStillStarting();

      const targetWindow =
        windows.find((w) => w.windowId === config.targetWindowId) ?? null;
      if (!targetWindow) {
        throw new ComputerUseError(
          "unsupported_target",
          "Target window is no longer available"
        );
      }
      record.targetWindow = targetWindow;

      const startVerdict = await this.safety
        .preStartCheck(targetWindow)
        .catch((error: unknown) => ({
          allowed: false as const,
          errorCode: "unknown_error" as const,
          reason: error instanceof Error ? error.message : String(error),
        }));
      await assertStillStarting();
      if (!startVerdict.allowed) {
        throw new ComputerUseError(
          startVerdict.errorCode ?? "unsupported_target",
          startVerdict.reason ?? "Session start was refused by safety controls"
        );
      }

      const hotkey = await this.stopController.register(sessionId);
      acquired.hotkey = hotkey;
      await assertStillStarting();
      if (hotkey === null) {
        throw new ComputerUseError(
          "stop_hotkey_unavailable",
          "Stop hotkey could not be registered; choose another combination"
        );
      }
      record.stopHotkey = hotkey;

      let visionLease: ComputerUseVisionLease | null = null;
      if (config.groundingModelRuntimeId !== null) {
        const leased = this.visionLeases
          ? await this.visionLeases
              .acquire({ sessionId, modelRuntimeId: config.groundingModelRuntimeId })
              .catch(() => null)
          : null;
        if (leased) {
          acquired.visionLeased = true;
        }
        await assertStillStarting();
        if (!leased) {
          throw new ComputerUseError(
            "model_not_ready",
            "Selected grounding model or its runtime is not installed or not compatible — install it or start a local-only session"
          );
        }
        visionLease = { modelRuntimeId: config.groundingModelRuntimeId, ...leased };
      }

      record.visionLease = visionLease;
      record.state = "READY";
      record.updatedAt = this.now();
      return this.summaryOf(record);
    } catch (error) {
      return failStart(error, acquired);
    }
  }

  /**
   * Stop a session: revoke the generation and clear queued input. Stop is
   * terminal for the revoked generation — no late continuation can revive
   * the session (audit A02). Cleanup is deadline-bounded (audit A06).
   */
  async stopSession(sessionId: string): Promise<ComputerUseSessionSummary> {
    const record = this.getRecord(sessionId);
    // Audit F07: stop is idempotent — stopping an already-stopped session
    // is a no-op summary return, never a second shared-adapter disposal
    // that could hit a NEWER session on the same supervisor.
    if (record.state === "STOPPED") {
      return this.summaryOf(record);
    }
    // Audit B01: a second Stop while teardown is pending SHARES it — the
    // adapter is disposed, the hotkey unregistered and the lease released
    // exactly once per session.
    if (record.teardown) {
      return record.teardown;
    }
    const teardown = this.teardownSession(record);
    const shared = teardown.finally(() => {
      record.teardown = null;
    });
    // Joiners still see a rejection; this only prevents an unhandled-rejection
    // warning when no second Stop is waiting on the shared promise.
    shared.catch(() => undefined);
    record.teardown = shared;
    return teardown;
  }

  /** The single teardown path of a session (audit B01); every step is deadline-bounded. */
  private async teardownSession(record: SessionRecord): Promise<ComputerUseSessionSummary> {
    const { sessionId } = record;
    // T06/D07: the session's vision resource versions go back first, so a
    // deferred upgrade or probe may proceed once the desktop is released.
    if (record.visionLease) this.visionLeases?.release(sessionId);
    const revokedGeneration = record.generation;
    record.state = "STOPPING";
    record.updatedAt = this.now();

    // Revoke first: any dispatch that starts after this point fails the
    // generation check, and late worker results are discarded.
    this.targetStore.invalidateGeneration(revokedGeneration);
    this.authorization.invalidateGeneration(revokedGeneration);
    this.taskAuthority.invalidateGeneration(sessionId, revokedGeneration);
    record.generation = revokedGeneration + 1;
    record.currentObservationId = null;
    record.currentObservationExpiresAt = null;
    record.currentObservationBounds = null;
    record.currentObservation = null;

    // Held input goes first so no key/button stays down while the backend
    // is torn down; a backend without the hook simply skips it.
    try {
      await this.raceDeadline(
        this.adapter.releaseHeldInput?.() ?? Promise.resolve(),
        STOP_RELEASE_INPUT_TIMEOUT_MS
      );
    } catch {
      /* release failure must not block disposal */
    }
    try {
      // Bounded disposal: a hung adapter cannot stall stop past the budget
      // (audit A06); the process-tree escalation is the adapter's owner.
      await this.raceDeadline(
        this.adapter.dispose?.() ?? Promise.resolve(),
        STOP_DISPOSE_TIMEOUT_MS
      );
    } catch {
      /* stop must complete even when the adapter misbehaves */
    }
    try {
      // Audit B01: the unregister is deadline-bounded too — a hung hotkey
      // service cannot wedge a session in STOPPING.
      await this.raceDeadline(
        this.stopController.unregister(sessionId),
        STOP_UNREGISTER_TIMEOUT_MS
      );
    } catch {
      /* hotkey unregister failure must not block lease release */
    }
    this.lease.release(sessionId);

    record.state = "STOPPED";
    record.stopHotkey = null;
    record.updatedAt = this.now();
    return this.summaryOf(record);
  }

  /**
   * Pause automation (human input, focus change, or user request). Accepts
   * every ACTIVE state (audit A02): pausing during observation, dispatch,
   * or verification must not throw. In-flight work finishes, but its
   * continuation will not resurrect READY.
   */
  async pauseSession(
    sessionId: string,
    reason: "user_request" | "human_input" | "focus_change" | "handoff"
  ): Promise<ComputerUseSessionSummary> {
    const record = this.getRecord(sessionId);
    const state: ComputerUseSessionState = record.state;
    if (state === "STOPPING" || state === "STOPPED" || state === "FAILED") {
      throw new ComputerUseError(
        "session_state_invalid",
        `Cannot pause from state ${state}`
      );
    }
    if (state === "PAUSED" && reason !== "handoff") {
      record.updatedAt = this.now();
      return this.summaryOf(record);
    }
    if (state === "HANDOFF" && reason === "handoff") {
      record.updatedAt = this.now();
      return this.summaryOf(record);
    }
    // Audit F01: pause/handoff REVOKE authority for the current generation —
    // a dispatch already past an await boundary must fail the generation
    // check at its next guard, never dispatch post-pause.
    this.targetStore.invalidateGeneration(record.generation);
    this.authorization.invalidateGeneration(record.generation);
    this.taskAuthority.invalidateGeneration(sessionId, record.generation);
    record.currentObservationId = null;
    record.currentObservationExpiresAt = null;
    record.currentObservationBounds = null;
    record.currentObservation = null;
    record.generation += 1;
    record.state = reason === "handoff" ? "HANDOFF" : "PAUSED";
    record.updatedAt = this.now();
    return this.summaryOf(record);
  }

  /**
   * Resume from PAUSED/HANDOFF: a fresh observation is required before any
   * input, so every target and approval of the old generation is
   * invalidated here (audit A02/A04).
   */
  async resumeSession(sessionId: string): Promise<ComputerUseSessionSummary> {
    const record = this.getRecord(sessionId);
    const state: ComputerUseSessionState = record.state;
    if (state !== "PAUSED" && state !== "HANDOFF") {
      throw new ComputerUseError(
        "session_state_invalid",
        `Cannot resume from state ${state}`
      );
    }
    this.targetStore.invalidateGeneration(record.generation);
    this.authorization.invalidateGeneration(record.generation);
    this.taskAuthority.invalidateGeneration(sessionId, record.generation);
    record.generation += 1;
    record.currentObservationId = null;
    record.currentObservationExpiresAt = null;
    record.currentObservationBounds = null;
    record.currentObservation = null;
    record.state = "READY";
    record.updatedAt = this.now();
    return this.summaryOf(record);
  }

  /** Mint a current-task approval (approval-UI path, audit A03). */
  approveTask(request: TaskApprovalRequest): ReturnType<ComputerUseTaskAuthority["grant"]> {
    const record = this.getRecord(request.sessionId);
    return this.taskAuthority.grant({
      ...request,
      generation: request.generation ?? record.generation,
    });
  }

  /** Observation entry point: records state and returns the adapter result. */
  async observe(sessionId: string): Promise<ComputerUseObservation> {
    const record = this.getRecord(sessionId);
    this.assertAuthority?.("capture");
    this.assertDispatchableState(record, "observe");
    const generationAtObserve = record.generation;
    record.state = "OBSERVING";
    record.updatedAt = this.now();
    // Audit B02: the adapter receives the correlation it must echo back.
    const context: ComputerUseObserveContext = {
      sessionId: record.sessionId,
      generation: generationAtObserve,
      requestId: `obs_${randomUUID()}`,
    };
    let observation: ComputerUseObservation;
    try {
      observation = await this.adapter.observe(record.config.targetWindowId, context);
    } catch (error) {
      // A stop during observation must not resurrect PAUSED (audit A02):
      // only mutate state when this generation still owns the session.
      if (this.isGenerationOwned(record, generationAtObserve)) {
        record.state = "PAUSED";
        record.updatedAt = this.now();
      }
      throw error;
    }
    if (!this.isGenerationOwned(record, generationAtObserve)) {
      // Stale adapter result after a stop/resume: discard, never revive, and
      // never touch the state the lifecycle now owns.
      throw new ComputerUseError(
        "target_stale",
        "Observation was captured for a different generation"
      );
    }
    // Audit B02: a reply that does not belong to THIS call is rejected while
    // the session recovers to an explicit retryable state instead of being
    // left wedged in OBSERVING.
    const mismatch = observationMismatch(
      observation,
      record.config.targetWindowId,
      record.generation,
      context.requestId
    );
    if (mismatch !== null) {
      this.recoverToRetryable(record);
      throw new ComputerUseError("target_stale", mismatch);
    }
    // New observation supersedes the previous one (audit A04).
    if (record.currentObservationId) {
      this.targetStore.invalidateObservation(record.currentObservationId);
    }
    record.currentObservationId = observation.metadata.observationId;
    record.currentObservationExpiresAt = observation.metadata.expiresAt;
    record.currentObservationBounds = observation.metadata.targetBounds;
    record.currentObservation = observation;
    if (record.state === "OBSERVING") {
      record.state = "READY";
    }
    record.updatedAt = this.now();
    return observation;
  }

  /**
   * T05/R04: switch the planner mode of any non-terminal live session. The
   * current generation is immediately revoked — in-flight observations,
   * handles and grants die — so disabling visual planner takes effect
   * immediately (including in-flight captures) and a mode change made while
   * PAUSED or HANDOFF is preserved across Resume. Terminal states refuse.
   */
  setPlannerMode(sessionId: string, mode: ComputerUsePlannerMode): ComputerUseSessionSummary {
    const record = this.getRecord(sessionId);
    if (record.state === "STOPPING" || record.state === "STOPPED" || record.state === "FAILED") {
      throw new ComputerUseError(
        "session_state_invalid",
        `Cannot change the planner mode from state ${record.state}`
      );
    }
    if (record.config.plannerMode === mode) return this.summaryOf(record);
    this.targetStore.invalidateGeneration(record.generation);
    this.authorization.invalidateGeneration(record.generation);
    this.taskAuthority.invalidateGeneration(sessionId, record.generation);
    record.config = { ...record.config, plannerMode: mode };
    record.generation += 1;
    record.currentObservationId = null;
    record.currentObservationExpiresAt = null;
    record.currentObservationBounds = null;
    record.currentObservation = null;
    if (record.state === "OBSERVING") {
      record.state = "READY";
    }
    record.updatedAt = this.now();
    return this.summaryOf(record);
  }

  /** Return the session's current unexpired observation, or null if absent/expired. */
  getCurrentObservation(sessionId: string): ComputerUseObservation | null {
    const record = this.sessions.get(sessionId);
    if (!record || !record.currentObservation) return null;
    if (record.currentObservationExpiresAt !== null && this.now() > record.currentObservationExpiresAt) {
      return null;
    }
    return record.currentObservation;
  }

  /** T08: enable or disable supervisor-enforced step-through on a live session. */
  setStepThrough(sessionId: string, enabled: boolean): ComputerUseSessionSummary {
    const record = this.getRecord(sessionId);
    if (record.state === "STOPPING" || record.state === "STOPPED" || record.state === "FAILED") {
      throw new ComputerUseError(
        "session_state_invalid",
        `Cannot change step-through mode from state ${record.state}`
      );
    }
    record.config = { ...record.config, stepThrough: enabled };
    record.updatedAt = this.now();
    return this.summaryOf(record);
  }

  /** Back to READY so the caller may retry; never overrides a lifecycle change (audit B02). */
  private recoverToRetryable(record: SessionRecord): void {
    if (record.state === "OBSERVING") {
      record.state = "READY";
      record.updatedAt = this.now();
    }
  }

  /**
   * Register an accessibility-resolved target. Both resolution paths return
   * the same target-handle contract (CU-VISION-02). The observation must be
   * the session's CURRENT one and the point must be finite and inside the
   * target window (audit A04).
   */
  registerAccessibilityTarget(
    sessionId: string,
    observationId: string,
    capturePoint: { x: number; y: number },
    region: { x: number; y: number; width: number; height: number }
  ): ComputerUseResolvedTarget {
    const record = this.getRecord(sessionId);
    // Audit F04: no minting while paused/handoff/stopped or mid-lifecycle.
    this.assertDispatchableState(record, "register a target on");
    this.assertObservationCurrent(record, observationId);
    this.assertObservationNotExpired(record);
    this.assertPointInWindow(record, capturePoint);
    this.assertRegionFinite(region);
    const now = this.now();
    const handle = this.targetStore.create({
      sessionId: record.sessionId,
      generation: record.generation,
      observationId,
      capturePoint,
      region,
      source: "accessibility",
      // Audit F04: a handle can never outlive its observation.
      expiresAt: this.cappedExpiry(now, record),
    });
    return this.targetStore.resolve(
      handle,
      { sessionId: record.sessionId, generation: record.generation },
      now
    );
  }

  /**
   * Register a host-resolved target from a grounding result: map the top
   * candidate through the recorded transform and mint a target handle.
   * Absent/ambiguous outcomes never create a handle (CU-VISION-07). The
   * region is mapped back to CAPTURE pixels through the inverse transform
   * (audit A12 region mapping).
   */
  registerGroundingTarget(
    sessionId: string,
    grounding: GroundingResult
  ): ComputerUseResolvedTarget {
    const record = this.getRecord(sessionId);
    if (grounding.generation !== record.generation) {
      throw new ComputerUseError(
        "target_stale",
        "Grounding result belongs to another generation"
      );
    }
    this.assertDispatchableState(record, "register a grounding target on");
    this.assertObservationCurrent(record, grounding.observationId);
    this.assertObservationNotExpired(record);
    if (grounding.outcome !== "resolved" || grounding.candidates.length === 0) {
      throw new ComputerUseError(
        grounding.outcome === "target_ambiguous"
          ? "target_ambiguous"
          : "target_not_found",
        `Grounding outcome was ${grounding.outcome}`
      );
    }
    const top = grounding.candidates[0];
    const point = mapNormalizedToCapture(grounding.transform, top.nx, top.ny);
    // Map normalized region extents back to capture pixels (inverse of the
    // per-axis resize; §11.2): width_capture = wNorm * modelWidth / scaleX.
    const regionWidthCapture =
      ((top.regionWidthNormalized ?? 0.02) * grounding.transform.modelWidth) /
      grounding.transform.scaleX;
    const regionHeightCapture =
      ((top.regionHeightNormalized ?? 0.02) * grounding.transform.modelHeight) /
      grounding.transform.scaleY;
    const region = {
      x: point.x - regionWidthCapture / 2,
      y: point.y - regionHeightCapture / 2,
      width: regionWidthCapture,
      height: regionHeightCapture,
    };
    this.assertPointInWindow(record, point);
    this.assertRegionFinite(region);
    const now = this.now();
    const handle = this.targetStore.create({
      sessionId: record.sessionId,
      generation: record.generation,
      observationId: grounding.observationId,
      capturePoint: point,
      region,
      source: "grounding",
      grounding,
      expiresAt: this.cappedExpiry(now, record),
    });
    return this.targetStore.resolve(
      handle,
      { sessionId: record.sessionId, generation: record.generation },
      now
    );
  }

  /**
   * Dispatch one authorized action. Serialized: one action per observation
   * cycle (design §10.2; audit A04 enforces exactly one). The dispatch
   * chain never rejects — errors are returned as ActionOutcomes so a failed
   * action cannot break the queue.
   */
  dispatch(
    sessionId: string,
    request: ComputerUseActionRequest,
    actionClass: ComputerUseActionRecord["actionClass"]
  ): Promise<ComputerUseActionOutcome> {
    const record = this.getRecord(sessionId);
    // Audit F06: the caller's class label is only a LOWER bound. The
    // host-side trusted classifier decides the effective class; a
    // "within_task" label can never downgrade a save/close/delete gesture.
    // Audit B03: a pointer activation is bound to the approval scope here
    // (no element yet) and re-bound to the current observation's element
    // immediately before input in dispatchNow.
    const effectiveClass = mergeActionClasses(
      actionClass,
      classifyActionClass(request, this.classificationContext(record, request, null))
    );
    const outcome = record.dispatchChain.then(
      () => this.dispatchNow(record, request, effectiveClass),
      () => this.dispatchNow(record, request, effectiveClass)
    );
    // Keep the chain alive even when dispatchNow returns a failed outcome.
    record.dispatchChain = outcome.then(
      () => undefined,
      () => undefined
    );
    return outcome;
  }

  private async dispatchNow(
    record: SessionRecord,
    request: ComputerUseActionRequest,
    actionClass: ComputerUseActionRecord["actionClass"]
  ): Promise<ComputerUseActionOutcome> {
    const ctx: DispatchContext = {
      record,
      request,
      actionClass,
      // Audit R05: an exact caller action id is honored (and deduplicated);
      // anything malformed falls back to a host-minted id.
      actionId: callerActionId(request.actionId) ?? `act_${randomUUID()}`,
      generationAtDispatch: record.generation,
      stateBeforeDispatch: record.state,
      target: null,
      destinationTarget: null,
      grantIssuedAt: 0,
    };
    // Audit R05: exact action deduplication — a repeated caller action id is
    // rejected before any authorization, safety check, or adapter call.
    if (ctx.actionId === callerActionId(request.actionId) && record.usedActionIds.has(ctx.actionId)) {
      return this.recordDispatchOutcome(
        ctx,
        this.outcome(ctx.actionId, ctx.generationAtDispatch, "rejected", undefined, "grant_invalid")
      );
    }
    if (ctx.actionId === callerActionId(request.actionId)) {
      if (record.usedActionIds.size >= MAX_REMEMBERED_ACTION_IDS) {
        const oldest = record.usedActionIds.values().next().value;
        if (oldest !== undefined) record.usedActionIds.delete(oldest);
      }
      record.usedActionIds.add(ctx.actionId);
    }
    // Audit R02: all pre-safety guards run synchronously with zero microtask
    // yields between checks and transitioning to AWAITING_AUTHORIZATION.
    const preFailure = this.runPreSafetyGuards(ctx);
    if (preFailure) {
      return this.recordDispatchOutcome(ctx, preFailure);
    }
    // Single async pre-dispatch boundary: native safety checks.
    const safetyFailure = await this.dispatchSafetyGuard(ctx);
    if (safetyFailure) {
      return this.recordDispatchOutcome(ctx, safetyFailure);
    }
    // Audit R02: final revocation, ownership, freshness, authority, endpoint,
    // and grant checks run synchronously and contiguously with executeDispatch's
    // synchronous adapter.dispatchInput(...) invocation — ZERO await gap.
    const postFailure = this.dispatchPostSafetyGuard(ctx);
    if (postFailure) {
      return this.recordDispatchOutcome(ctx, postFailure);
    }
    const outcome = await this.executeDispatch(ctx);
    return this.recordDispatchOutcome(ctx, outcome);
  }

  private runPreSafetyGuards(ctx: DispatchContext): ComputerUseActionOutcome | null {
    return (
      this.dispatchEntryGuard(ctx) ??
      this.dispatchTargetGuard(ctx) ??
      this.dispatchClassGuard(ctx) ??
      this.dispatchAuthorityGuard(ctx) ??
      this.dispatchGrantGuard(ctx)
    );
  }

  private recordDispatchOutcome(
    ctx: DispatchContext,
    outcome: ComputerUseActionOutcome
  ): ComputerUseActionOutcome {
    this.appendAction(ctx.record, {
      actionId: ctx.actionId,
      sessionId: ctx.record.sessionId,
      generation: ctx.generationAtDispatch,
      request: ctx.request,
      actionClass: ctx.actionClass,
      grantIssuedAt: ctx.grantIssuedAt,
      outcome,
    });
    return outcome;
  }

  /** Guard 1 + dispatchable state + observation currency (audit A04). */
  private dispatchEntryGuard(ctx: DispatchContext): ComputerUseActionOutcome | null {
    const { record, request, actionId, generationAtDispatch } = ctx;
    if (this.isRevoked(record, generationAtDispatch)) {
      return this.outcome(actionId, generationAtDispatch, "rejected", undefined, "session_invalid");
    }
    try {
      this.assertDispatchableState(record, "dispatch");
    } catch (error) {
      return this.failedOutcome(actionId, generationAtDispatch, error);
    }
    ctx.stateBeforeDispatch = record.state;
    const observationExpired =
      record.currentObservationExpiresAt !== null && this.now() > record.currentObservationExpiresAt;
    if (!record.currentObservationId || request.observationId !== record.currentObservationId || observationExpired) {
      return this.outcome(actionId, generationAtDispatch, "rejected", undefined, "target_stale");
    }
    return null;
  }

  /** The host-resolved target: both endpoints of a drag are host-minted and current (T01b). */
  private dispatchTargetGuard(ctx: DispatchContext): ComputerUseActionOutcome | null {
    const { record, request } = ctx;
    try {
      const target = this.targetStore.resolve(
        request.targetHandle,
        { sessionId: record.sessionId, generation: record.generation },
        this.now()
      );
      if (target.observationId !== request.observationId) {
        throw new ComputerUseError("target_stale", "Target handle belongs to a different observation");
      }
      // Executor coordinates derive ONLY from the host target (audit A04).
      if (request.point) {
        const dx = Math.abs(request.point.x - target.capturePoint.x);
        const dy = Math.abs(request.point.y - target.capturePoint.y);
        if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx > TARGET_POINT_TOLERANCE_PX || dy > TARGET_POINT_TOLERANCE_PX) {
          throw new ComputerUseError("coordinates_invalid", "Request point does not match the host-resolved target");
        }
      }
      if (request.actionKind === "drag") {
        ctx.destinationTarget = this.resolveDragDestination(record, request);
      }
      ctx.target = target;
      return null;
    } catch (error) {
      return this.failedOutcome(ctx.actionId, ctx.generationAtDispatch, error);
    }
  }

  private resolveDragDestination(
    record: SessionRecord,
    request: ComputerUseActionRequest
  ): ComputerUseResolvedTarget {
    if (!request.toHandle) {
      throw new ComputerUseError("coordinates_invalid", "drag requires a destination handle");
    }
    const destination = this.targetStore.resolve(
      request.toHandle,
      { sessionId: record.sessionId, generation: record.generation },
      this.now()
    );
    if (destination.observationId !== request.observationId) {
      throw new ComputerUseError("target_stale", "Drag destination belongs to a different observation");
    }
    this.assertPointInWindow(record, destination.capturePoint);
    return destination;
  }

  /** Audit B03: the class is revalidated against the resolved point's element. */
  private dispatchClassGuard(ctx: DispatchContext): ComputerUseActionOutcome | null {
    const revalidatedClass = classifyActionClass(ctx.request, this.classificationContext(ctx.record, ctx.request, ctx.target));
    if (actionClassRank(revalidatedClass) <= actionClassRank(ctx.actionClass)) {
      return null;
    }
    return this.outcome(ctx.actionId, ctx.generationAtDispatch, "rejected", undefined, "permission_denied");
  }

  /** Task authority (audit A03) + live input authority (audit R02/R04). */
  private dispatchAuthorityGuard(ctx: DispatchContext): ComputerUseActionOutcome | null {
    try {
      this.assertAuthority?.("input");
      this.taskAuthority.assertDispatchAllowed({
        sessionId: ctx.record.sessionId,
        generation: ctx.record.generation,
        actionClass: ctx.actionClass,
        requestHash: hashOf(ctx.request),
        now: this.now(),
      });
      return null;
    } catch (error) {
      return this.failedOutcome(ctx.actionId, ctx.generationAtDispatch, error);
    }
  }

  /** Grant: mint + validate immediately before safety checks. */
  private dispatchGrantGuard(ctx: DispatchContext): ComputerUseActionOutcome | null {
    const { record, request, actionClass, actionId, generationAtDispatch } = ctx;
    record.state = "AWAITING_AUTHORIZATION";
    try {
      const grant = this.authorization.mint({
        sessionId: record.sessionId,
        generation: record.generation,
        request,
        actionClass,
        observationId: ctx.target?.observationId ?? request.observationId,
        actionId,
        now: this.now(),
      });
      ctx.grantIssuedAt = grant.issuedAt;
      this.authorization.validate(actionId, { sessionId: record.sessionId, generation: record.generation, request }, this.now());
      return null;
    } catch (error) {
      this.restoreDispatchableState(record, ctx.stateBeforeDispatch, generationAtDispatch);
      return this.failedOutcome(actionId, generationAtDispatch, error);
    }
  }

  /** Safety pre-checks run for every dispatch (design §10.5 / decision 13 / audit R04). */
  private async dispatchSafetyGuard(ctx: DispatchContext): Promise<ComputerUseActionOutcome | null> {
    const { record, request, actionId, generationAtDispatch } = ctx;
    if (request.actionKind === "drag" && !ctx.destinationTarget) {
      try {
        ctx.destinationTarget = this.resolveDragDestination(record, request);
      } catch (error) {
        this.authorization.consume(actionId);
        this.restoreDispatchableState(record, ctx.stateBeforeDispatch, generationAtDispatch);
        return this.failedOutcome(actionId, generationAtDispatch, error);
      }
    }
    try {
      const verdict = await this.safety.preDispatchCheck({
        sessionId: record.sessionId,
        generation: record.generation,
        request,
        target: ctx.target as ComputerUseResolvedTarget,
        ...(ctx.destinationTarget ? { destinationTarget: ctx.destinationTarget } : {}),
        targetWindowId: record.config.targetWindowId,
      });
      if (this.isRevoked(record, generationAtDispatch)) {
        this.authorization.consume(actionId);
        return this.outcome(actionId, generationAtDispatch, "cancelled");
      }
      if (verdict.allowed) {
        return null;
      }
      this.authorization.consume(actionId);
      this.restoreDispatchableState(record, ctx.stateBeforeDispatch, generationAtDispatch);
      return this.outcome(actionId, generationAtDispatch, "rejected", undefined, verdict.errorCode ?? "unsupported_target");
    } catch (error) {
      this.authorization.consume(actionId);
      if (this.isRevoked(record, generationAtDispatch)) {
        return this.outcome(actionId, generationAtDispatch, "cancelled");
      }
      this.restoreDispatchableState(record, ctx.stateBeforeDispatch, generationAtDispatch);
      return this.failedOutcome(actionId, generationAtDispatch, error);
    }
  }

  /** Guard 2 (audits A01/F01/F03/R02): revalidates everything synchronously after safety await. */
  private dispatchPostSafetyGuard(ctx: DispatchContext): ComputerUseActionOutcome | null {
    const failure = this.postSafetyFailure(ctx);
    if (failure !== null) {
      this.authorization.consume(ctx.actionId);
      // Restore owned usable state ONLY if this generation still owns AWAITING_AUTHORIZATION;
      // stricter revoked states (PAUSED/STOPPING/STOPPED) are always preserved.
      this.restoreDispatchableState(ctx.record, ctx.stateBeforeDispatch, ctx.generationAtDispatch);
    }
    return failure;
  }

  private postSafetyFailure(ctx: DispatchContext): ComputerUseActionOutcome | null {
    const { record, request, actionId, generationAtDispatch } = ctx;
    const rejected = (code: ComputerUseActionOutcome["errorCode"]): ComputerUseActionOutcome =>
      this.outcome(actionId, generationAtDispatch, "rejected", undefined, code);
    if (this.isRevoked(record, generationAtDispatch)) {
      return this.outcome(actionId, generationAtDispatch, "cancelled");
    }
    if (!this.lease.isHeldBy(record.sessionId) || record.state !== "AWAITING_AUTHORIZATION") {
      return this.outcome(actionId, generationAtDispatch, "cancelled");
    }
    const observationExpired =
      record.currentObservationExpiresAt !== null && this.now() > record.currentObservationExpiresAt;
    if (record.currentObservationId !== request.observationId || observationExpired) {
      return rejected("target_stale");
    }
    const targetError = this.targetsStillResolvable(ctx);
    if (targetError !== null) {
      return rejected(targetError);
    }
    const authorityFailure = this.dispatchAuthorityGuard(ctx);
    if (authorityFailure !== null) {
      return authorityFailure;
    }
    if (!this.grantStillValid(ctx)) {
      return this.failedOutcome(actionId, generationAtDispatch, new ComputerUseError("grant_invalid", "Grant expired during safety checks"));
    }
    return null;
  }

  /** Both endpoints are re-resolved after the safety await and kept for the adapter call (audit R02/R05). */
  private targetsStillResolvable(ctx: DispatchContext): ComputerUseActionOutcome["errorCode"] | null {
    const { record, request } = ctx;
    try {
      const target = this.targetStore.resolve(
        request.targetHandle,
        { sessionId: record.sessionId, generation: record.generation },
        this.now()
      );
      if (target.observationId !== request.observationId) {
        return "target_stale";
      }
      this.assertPointInWindow(record, target.capturePoint);
      ctx.target = target;
      if (request.actionKind === "drag") {
        ctx.destinationTarget = this.resolveDragDestination(record, request);
      }
      return null;
    } catch (error) {
      return error instanceof ComputerUseError ? error.code : "target_stale";
    }
  }

  private grantStillValid(ctx: DispatchContext): boolean {
    try {
      this.authorization.validate(
        ctx.actionId,
        { sessionId: ctx.record.sessionId, generation: ctx.record.generation, request: ctx.request },
        this.now()
      );
      return true;
    } catch {
      return false;
    }
  }

  /** The adapter call itself, then verification (injection ≠ completion). */
  private async executeDispatch(ctx: DispatchContext): Promise<ComputerUseActionOutcome> {
    const { record, request, actionId, generationAtDispatch } = ctx;
    record.state = "EXECUTING";
    record.updatedAt = this.now();
    let dispatchedAt = 0;
    let adapterUncertain = false;
    try {
      const result = await this.adapter.dispatchInput(request, {
        sessionId: record.sessionId,
        generation: record.generation,
        actionId,
        // Audit R05: the checked endpoints travel with the action so the
        // backend receives geometry it can validate, never a bare handle.
        ...(targetBinding(ctx.target) ? { resolvedTarget: targetBinding(ctx.target) } : {}),
        ...(targetBinding(ctx.destinationTarget)
          ? { resolvedDestinationTarget: targetBinding(ctx.destinationTarget) }
          : {}),
      });
      dispatchedAt = result.dispatchedAt;
      // Audit R05: timestamped backend uncertainty is a first-class fact and
      // is never flattened into a normal dispatch by a later verifier.
      adapterUncertain = result.uncertain === true;
    } catch (error) {
      return this.inputFailedOutcome(ctx, error);
    }

    this.authorization.consume(actionId);
    // One action per observation (audits A04/F04/R02): invalidate the
    // dispatched observation without clobbering a newer generation's observation.
    this.consumeDispatchedObservation(record, request.observationId);

    // Guard 3: a stop/pause during adapter execution must not read as success.
    if (this.isRevoked(record, generationAtDispatch)) {
      return this.revokedOutcome(actionId, generationAtDispatch, dispatchedAt);
    }

    if (adapterUncertain) {
      // The backend could not confirm what it did: report the native timestamp
      // and uncertainty without waiting for a verifier that cannot settle it.
      // Like a verifier failure, the session returns to READY so the caller
      // can re-observe and decide; the uncertain action is never auto-retried.
      if (this.isGenerationOwned(record, generationAtDispatch) && record.state === "EXECUTING") {
        record.state = "READY";
        record.updatedAt = this.now();
      }
      return {
        actionId,
        generation: generationAtDispatch,
        dispatchedAt,
        outcome: "uncertain",
        errorCode: "execution_uncertain",
        verification: { verified: false, reason: "backend reported uncertain dispatch" },
      };
    }

    record.state = "VERIFYING";
    record.updatedAt = this.now();
    const verification = await this.verifyDispatch(ctx);

    // Guard 4 (audit A02): a stop/pause during verification must not revive
    // the session; only the state this dispatch still owns transitions.
    if (this.isRevoked(record, generationAtDispatch) || record.state !== "VERIFYING") {
      return this.revokedOutcome(actionId, generationAtDispatch, dispatchedAt);
    }

    if (record.config.stepThrough) {
      // T08: step-through enforces at most one action per user-resumed step;
      // revoke the generation so the next step requires explicit resume AND a
      // fresh observation.
      this.targetStore.invalidateGeneration(record.generation);
      this.authorization.invalidateGeneration(record.generation);
      this.taskAuthority.invalidateGeneration(record.sessionId, record.generation);
      record.generation += 1;
      record.currentObservationId = null;
      record.currentObservationExpiresAt = null;
      record.currentObservationBounds = null;
      record.currentObservation = null;
      record.state = "PAUSED";
    } else {
      record.state = "READY";
    }
    record.updatedAt = this.now();
    return {
      actionId,
      generation: generationAtDispatch,
      dispatchedAt,
      // Audit F05: input already occurred — a verifier failure is UNCERTAIN.
      outcome: verification.verified ? "succeeded" : "uncertain",
      verification,
    };
  }

  /** Audit F05: input may have partially happened — always uncertain, and only the owning callback pauses. */
  private inputFailedOutcome(ctx: DispatchContext, error: unknown): ComputerUseActionOutcome {
    const { record, request, actionId, generationAtDispatch } = ctx;
    this.authorization.consume(actionId);
    this.consumeDispatchedObservation(record, request.observationId);
    if (this.isGenerationOwned(record, generationAtDispatch)) {
      record.state = "PAUSED";
      record.updatedAt = this.now();
    }
    return {
      actionId,
      generation: generationAtDispatch,
      dispatchedAt: 0,
      outcome: "uncertain",
      errorCode: "execution_uncertain",
      verification: { verified: false, reason: error instanceof Error ? error.message : "input error" },
    };
  }

  private consumeDispatchedObservation(record: SessionRecord, observationId: string): void {
    this.targetStore.invalidateObservation(observationId);
    if (record.currentObservationId === observationId) {
      record.currentObservationId = null;
      record.currentObservationExpiresAt = null;
      record.currentObservationBounds = null;
      record.currentObservation = null;
    }
  }

  private async verifyDispatch(ctx: DispatchContext): Promise<NonNullable<ComputerUseActionOutcome["verification"]>> {
    if (!this.adapter.verify) {
      // Audit A08: injection alone is NEVER task completion.
      return { verified: false, reason: "no post-action verifier is configured" };
    }
    try {
      const verified = await this.adapter.verify(ctx.request, ctx.record.generation);
      return verified ? { verified: true } : { verified: false, reason: "post-action state not observed" };
    } catch (error) {
      return { verified: false, reason: error instanceof Error ? error.message : "verification error" };
    }
  }

  /** T06/D07/T08: the vision resource versions a live session has leased. */
  getVisionLease(sessionId: string): ComputerUseVisionLease | null {
    return this.sessions.get(sessionId)?.visionLease ?? null;
  }

  /** Current session summaries (renderer-visible shape). */
  listSessions(): ComputerUseSessionSummary[] {
    return [...this.sessions.values()].map((record) => this.summaryOf(record));
  }

  getSummary(sessionId: string): ComputerUseSessionSummary {
    return this.summaryOf(this.getRecord(sessionId));
  }

  /** Recent action records (bounded; audit/trace surface). */
  listActions(sessionId: string): ComputerUseActionRecord[] {
    return [...this.getRecord(sessionId).actionLog];
  }

  /** Discard late worker results whose generation is stale (design §5.6). */
  isGenerationCurrent(sessionId: string, generation: number): boolean {
    const record = this.sessions.get(sessionId);
    return record !== undefined && record.generation === generation;
  }

  // ---- audit-fix helpers ----

  /** True when a stop/pause revoked the dispatch's generation (audit A01). */
  private isRevoked(
    record: SessionRecord,
    generationAtDispatch: ComputerUseSessionGeneration
  ): boolean {
    return (
      record.generation !== generationAtDispatch ||
      this.isStateStoppingOrStopped(record)
    );
  }

  /** True when this generation still owns the session (no stop/resume). */
  private isGenerationOwned(
    record: SessionRecord,
    generation: ComputerUseSessionGeneration
  ): boolean {
    return record.generation === generation && !this.isStateStoppingOrStopped(record);
  }

  /**
   * Outcome of a dispatch revoked after its input was sent (audit B01):
   * possible-dispatch evidence is kept — uncertain with the dispatch
   * timestamp — and only a revocation BEFORE dispatch is a clean cancel.
   */
  private revokedOutcome(
    actionId: string,
    generation: ComputerUseSessionGeneration,
    dispatchedAt: number
  ): ComputerUseActionOutcome {
    if (dispatchedAt > 0) {
      return {
        actionId,
        generation,
        dispatchedAt,
        outcome: "uncertain",
        errorCode: "execution_uncertain",
        verification: { verified: false, reason: "revoked after dispatch; completion unverified" },
      };
    }
    return this.outcome(actionId, generation, "cancelled");
  }

  /**
   * Trusted context for the classifier (audit B03): the accessibility element
   * under the host-resolved point in the CURRENT observation, and whether an
   * exact-request task approval is active for this action.
   */
  private classificationContext(
    record: SessionRecord,
    request: ComputerUseActionRequest,
    target: ComputerUseResolvedTarget | null
  ): ActionClassificationContext {
    const element =
      target && record.currentObservation
        ? elementUnderPoint(record.currentObservation.elements, target.capturePoint)
        : undefined;
    const requestHash = hashOf(request);
    const exactApproval = this.taskAuthority
      .listActive(record.sessionId, this.now())
      .some((approval) => approval.requestHash === requestHash);
    return { element, exactApproval };
  }

  /** Restore the pre-dispatch state on early exits (audit A08/R02 wedged states). */
  private restoreDispatchableState(
    record: SessionRecord,
    stateBeforeDispatch: ComputerUseSessionState,
    generationAtDispatch: ComputerUseSessionGeneration,
    onInputError?: ComputerUseSessionState
  ): void {
    // Only when this generation still owns the session and the intermediate
    // AWAITING_AUTHORIZATION state it set — never overwrite a revoked or newer state.
    if (!this.isGenerationOwned(record, generationAtDispatch)) return;
    if (record.state !== "AWAITING_AUTHORIZATION") return;
    record.state =
      onInputError ??
      (stateBeforeDispatch === "AWAITING_AUTHORIZATION"
        ? "READY"
        : stateBeforeDispatch);
    record.updatedAt = this.now();
  }

  private invalidateObservationTargets(record: SessionRecord): void {
    if (record.currentObservationId) {
      this.targetStore.invalidateObservation(record.currentObservationId);
    }
  }

  private assertObservationCurrent(
    record: SessionRecord,
    observationId: string
  ): void {
    if (record.currentObservationId !== observationId) {
      throw new ComputerUseError(
        "target_stale",
        "Observation is not the session's current observation"
      );
    }
  }

  private assertPointInWindow(
    record: SessionRecord,
    point: { x: number; y: number }
  ): void {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) {
      throw new ComputerUseError(
        "coordinates_invalid",
        "Target point must be finite"
      );
    }
    // Audit F04: capture-local points compare against the OBSERVATION's
    // capture bounds (the same coordinate space the point came from), not
    // the window's original desktop bounds.
    const bounds = record.currentObservationBounds;
    if (!bounds) return; // no observation geometry recorded; skip bounds check
    if (
      point.x < bounds.x ||
      point.y < bounds.y ||
      point.x > bounds.x + bounds.width ||
      point.y > bounds.y + bounds.height
    ) {
      throw new ComputerUseError(
        "coordinates_invalid",
        "Target point lies outside the observed capture bounds"
      );
    }
  }

  /** A handle never outlives its observation (audit F04). */
  private cappedExpiry(now: number, record: SessionRecord): number {
    const ttl = now + TARGET_TTL_MS;
    return record.currentObservationExpiresAt !== null
      ? Math.min(ttl, record.currentObservationExpiresAt)
      : ttl;
  }

  private assertObservationNotExpired(record: SessionRecord): void {
    if (
      record.currentObservationExpiresAt !== null &&
      this.now() > record.currentObservationExpiresAt
    ) {
      throw new ComputerUseError(
        "target_stale",
        "The current observation has expired; re-observe"
      );
    }
  }

  private assertRegionFinite(region: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): void {
    if (
      !Number.isFinite(region.x) ||
      !Number.isFinite(region.y) ||
      !Number.isFinite(region.width) ||
      !Number.isFinite(region.height) ||
      region.width < 0 ||
      region.height < 0
    ) {
      throw new ComputerUseError(
        "coordinates_invalid",
        "Target region must be finite and non-negative"
      );
    }
  }

  private async raceDeadline<T>(
    promise: Promise<T>,
    timeoutMs: number
  ): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
    });
    try {
      return await Promise.race([promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Read state through a call so concurrent transitions defeat CFA narrowing. */
  private isStateStoppingOrStopped(record: SessionRecord): boolean {
    const state: ComputerUseSessionState = record.state;
    return state === "STOPPING" || state === "STOPPED";
  }

  private assertDispatchableState(
    record: SessionRecord,
    operation: string
  ): void {
    const dispatchable: ComputerUseSessionState[] = [
      "READY",
      "OBSERVING",
      "GROUNDING",
    ];
    if (!dispatchable.includes(record.state)) {
      throw new ComputerUseError(
        "session_state_invalid",
        `Cannot ${operation} from state ${record.state}`
      );
    }
  }

  private failedOutcome(
    actionId: string,
    generation: number,
    error: unknown
  ): ComputerUseActionOutcome {
    const code =
      error instanceof ComputerUseError ? error.code : "unknown_error";
    return {
      actionId,
      generation,
      dispatchedAt: 0,
      outcome: "failed",
      errorCode: code,
    };
  }

  private outcome(
    actionId: string,
    generation: number,
    outcome: ComputerUseActionOutcome["outcome"],
    verification?: ComputerUseActionOutcome["verification"],
    errorCode?: ComputerUseActionOutcome["errorCode"]
  ): ComputerUseActionOutcome {
    return {
      actionId,
      generation,
      dispatchedAt: 0,
      outcome,
      verification,
      errorCode,
    };
  }

  private appendAction(record: SessionRecord, entry: ComputerUseActionRecord): void {
    record.actionLog.push(entry);
    if (record.actionLog.length > MAX_ACTIONS_PER_SESSION) {
      record.actionLog.shift();
    }
  }

  private summaryOf(record: SessionRecord): ComputerUseSessionSummary {
    return {
      sessionId: record.sessionId,
      state: record.state,
      generation: record.generation,
      targetWindow: record.targetWindow,
      plannerMode: record.config.plannerMode,
      groundingModelRuntimeId: record.config.groundingModelRuntimeId,
      ...(record.config.stepThrough !== undefined ? { stepThrough: record.config.stepThrough } : {}),
      startedAt: record.startedAt,
      updatedAt: record.updatedAt,
      stopHotkey: record.stopHotkey,
    };
  }

  private getRecord(sessionId: string): SessionRecord {
    const record = this.sessions.get(sessionId);
    if (!record) {
      throw new ComputerUseError("session_invalid", "Unknown session");
    }
    return record;
  }
}

/** Canonical request hash for task-authority checks (shared helper). */
function hashOf(request: ComputerUseActionRequest): string {
  // Reuse the authorization's canonical hashing so approval and grant bind
  // to the identical identity.
  return hashActionRequest(request);
}

/** The smallest accessibility element containing the point, if any (audit B03). */
function elementUnderPoint(
  elements: readonly ComputerUseUiElement[],
  point: { readonly x: number; readonly y: number }
): { readonly role: string; readonly name: string } | undefined {
  let best: ComputerUseUiElement | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (const element of elements) {
    const { x, y, width, height } = element.bounds;
    const contains =
      point.x >= x && point.x <= x + width && point.y >= y && point.y <= y + height;
    if (!contains) continue;
    const area = width * height;
    if (area < bestArea) {
      best = element;
      bestArea = area;
    }
  }
  return best ? { role: best.role, name: best.name } : undefined;
}

/**
 * Why an observation reply does not belong to the call that requested it
 * (audit B02), or null when it does. Generation and window identity are
 * mandatory; a request id is checked when the adapter echoed one.
 */
function observationMismatch(
  observation: ComputerUseObservation,
  targetWindowId: string,
  generation: ComputerUseSessionGeneration,
  requestId: string
): string | null {
  if (observation.metadata.generation !== generation) {
    return "Observation was captured for a different generation";
  }
  if (observation.metadata.requestId !== undefined && observation.metadata.requestId !== requestId) {
    return "Observation answers a different observation request";
  }
  if (observation.metadata.targetWindowId !== targetWindowId) {
    return "Observation names a different target window";
  }
  return null;
}
