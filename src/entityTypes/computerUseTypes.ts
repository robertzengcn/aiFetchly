/**
 * Computer Use — strict type contracts for the host-owned subsystem.
 *
 * The AiFetchly main process owns sessions, the target store, coordinate
 * transforms, action grants, the desktop lease, and stop. No plugin, adapter,
 * or worker process can authorize input; these types make that boundary
 * explicit by keeping authority-bearing fields host-side only.
 *
 * See docs/prd/computer-use-aifetchly-technical-design.md §9.2, §10, §11.
 */

/** Supervisor session states (design §10.1). Adapters are authority-stateless. */
export type ComputerUseSessionState =
  | "STARTING"
  | "READY"
  | "OBSERVING"
  | "GROUNDING"
  | "AWAITING_AUTHORIZATION"
  | "EXECUTING"
  | "VERIFYING"
  | "PAUSED"
  | "HANDOFF"
  | "STOPPING"
  | "STOPPED"
  | "FAILED";

/** Monotonic per-session generation; increments on stop/restart/handoff/planner-mode change. */
export type ComputerUseSessionGeneration = number;

/** Opaque host-minted handle. Model-visible; never convertible back to authority. */
export type ComputerUseTargetHandle = string;

/**
 * Shared session-id contract (audit A07): the supervisor mints
 * `cus_<uuid>`; every IPC schema validates against this exact pattern so a
 * start result round-trips through Stop/Pause/Resume and UI calls.
 */
export const COMPUTER_USE_SESSION_ID_PATTERN =
  /^cus_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isComputerUseSessionId(value: string): boolean {
  return COMPUTER_USE_SESSION_ID_PATTERN.test(value);
}

/** Opaque observation id bound to a capture and a generation. */
export type ComputerUseObservationId = string;

/** Planner routing modes (PRD §6.4). */
export type ComputerUsePlannerMode = "local_only" | "visual";

/** Authorization classes derived from the PRD W-1 table and CU-PERM-04. */
export type ComputerUseActionClass =
  | "read_only"
  | "within_task"
  | "confirmation_required"
  | "consequential";

/** Action kinds the supervisor can dispatch through a desktop adapter. */
export type ComputerUseActionKind =
  | "click"
  | "double_click"
  | "right_click"
  | "move_pointer"
  | "drag"
  | "type_text"
  | "key"
  | "hotkey"
  | "scroll";

/**
 * Stable, user-safe error codes shared across supervisor, adapters, worker,
 * and IPC boundaries (design §9.3). Renderer text is localized from the code.
 */
export type ComputerUseErrorCode =
  | "desktop_busy"
  | "session_invalid"
  | "session_state_invalid"
  | "unsupported_target"
  | "own_window"
  | "elevated_window"
  | "host_elevated"
  | "stop_hotkey_unavailable"
  | "target_not_found"
  | "target_ambiguous"
  | "target_stale"
  | "coordinates_invalid"
  | "grant_invalid"
  | "permission_denied"
  | "planner_mode_unavailable"
  | "model_not_ready"
  | "backend_unavailable"
  | "execution_uncertain"
  | "verification_failed"
  | "ai_disabled"
  | "unknown_error";

/** Retry classification carried by normalized errors (design §9.3). */
export type ComputerUseRetryClassification =
  | "never"
  | "after_reobserve"
  | "after_user_action"
  | "immediate";

/** Typed error thrown/returned across Computer Use boundaries. */
export class ComputerUseError extends Error {
  readonly code: ComputerUseErrorCode;
  readonly retry: ComputerUseRetryClassification;
  /** Correlation id for traces; never contains paths or secrets. */
  readonly correlationId?: string;

  constructor(
    code: ComputerUseErrorCode,
    message: string,
    retry: ComputerUseRetryClassification = "never",
    correlationId?: string
  ) {
    super(message);
    this.name = "ComputerUseError";
    this.code = code;
    this.retry = retry;
    this.correlationId = correlationId;
  }
}

/** Native window identity as reported by a desktop adapter (untrusted text). */
export interface ComputerUseWindowInfo {
  readonly windowId: string;
  readonly title: string;
  readonly processName: string;
  readonly processId: number;
  readonly bounds: ComputerUseRect;
}

/** Device-independent rectangle used for window bounds and masking. */
export interface ComputerUseRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Metadata bound to every observation (staleness contract, design §11.4). */
export interface ComputerUseObservationMetadata {
  readonly observationId: ComputerUseObservationId;
  readonly generation: ComputerUseSessionGeneration;
  /** Echoes ComputerUseObserveContext.requestId when the caller supplied one (audit B02). */
  readonly requestId?: string;
  /** Monotonic capture timestamp (ms, main-process clock). */
  readonly capturedAt: number;
  readonly targetWindowId: string;
  readonly foregroundWindowId: string | null;
  readonly targetBounds: ComputerUseRect;
  readonly displayConfigurationKey: string;
  /** Observation expiry (ms epoch); expired observations never dispatch. */
  readonly expiresAt: number;
  /** Audit R05: preserve normalized capture geometry and units from observation-v1. */
  readonly executorUnits?: "desktop_physical_pixels" | "desktop_logical_points";
  readonly captureWidthPx?: number;
  readonly captureHeightPx?: number;
  readonly downsampling?: {
    readonly originalWidthPx: number;
    readonly originalHeightPx: number;
    readonly method: "none" | "lanczos" | "bilinear" | "area" | "unknown";
  };
  readonly imageSha256?: string;
  /** T05: planner mode and whether an image was actually attached for this step. */
  readonly plannerMode?: "local_only" | "visual";
  readonly plannerImageAttached?: boolean;
}

/** Transient target-only capture bytes for approved visual-planner handoff (T05). Never persisted or logged. */
export interface ComputerUseTransientTargetImage {
  readonly mimeType: "image/png" | "image/jpeg";
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly sha256: string;
}

/** Structured observation normalized from accessibility data. Untrusted text. */
export interface ComputerUseObservation {
  readonly metadata: ComputerUseObservationMetadata;
  /** Bounded accessibility text; never expanded into authority. */
  readonly structuredText: string;
  readonly elements: readonly ComputerUseUiElement[];
  /** T05: transient target-only image; routed ONLY via modelArtifacts when consented and non-sensitive. */
  readonly transientTargetImage?: ComputerUseTransientTargetImage;
}

/** One normalized accessibility element. */
export interface ComputerUseUiElement {
  readonly elementId: string;
  readonly role: string;
  readonly name: string;
  readonly bounds: ComputerUseRect;
  readonly value?: string;
  readonly disabled?: boolean;
}

/** Preprocessing transform record accompanying a grounding result (design §11.2). */
export interface GroundingTransform {
  /** Model-input image size after smart_resize (px). */
  readonly modelWidth: number;
  readonly modelHeight: number;
  /** Crop origin in original capture pixels. */
  readonly cropX: number;
  readonly cropY: number;
  /** Per-axis scales from crop pixels to model pixels (anisotropic). */
  readonly scaleX: number;
  readonly scaleY: number;
  /** Left/top padding inside the model input (px), if any. */
  readonly padX: number;
  readonly padY: number;
}

/** A grounding candidate point in normalized model-output coordinates. */
export interface GroundingCandidate {
  /** Normalized [0,1] over the model-input image. */
  readonly nx: number;
  readonly ny: number;
  /** Model-specific activation score; NOT a probability. */
  readonly score: number;
  readonly regionWidthNormalized?: number;
  readonly regionHeightNormalized?: number;
}

/** Model/adapter identity recorded with every grounding result (CU-VISION-15). */
export interface GroundingModelIdentity {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly modelArchitecture: string;
  readonly runtimeId: string;
  readonly runtimeVersion: string;
  readonly preprocessingRevision: string;
  readonly decodingRevision: string;
  readonly calibrationRevision: string;
  readonly executionProvider: string;
}

/** Result of a grounding call after worker-boundary validation. */
export interface GroundingResult {
  readonly requestKey: string;
  readonly generation: ComputerUseSessionGeneration;
  readonly observationId: ComputerUseObservationId;
  readonly candidates: readonly GroundingCandidate[];
  readonly transform: GroundingTransform;
  readonly identity: GroundingModelIdentity;
  readonly timings: {
    readonly preprocessMs: number;
    readonly inferenceMs: number;
    readonly postprocessMs: number;
  };
  readonly outcome: GroundingOutcome;
}

/** Calibrated outcome classification (design §5.7). */
export type GroundingOutcome =
  | "resolved"
  | "target_ambiguous"
  | "target_not_found";

/** Host-resolved target stored in the supervisor's target store. */
export interface ComputerUseResolvedTarget {
  readonly handle: ComputerUseTargetHandle;
  /** Owning session: a handle minted by one session is foreign to another. */
  readonly sessionId: string;
  readonly generation: ComputerUseSessionGeneration;
  readonly observationId: ComputerUseObservationId;
  /** Resolved point in capture pixels. */
  readonly capturePoint: { readonly x: number; readonly y: number };
  readonly region: ComputerUseRect;
  readonly source: "accessibility" | "grounding";
  readonly grounding?: GroundingResult;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** Outcome of a dispatched action (CU-VISION-06: injection ≠ completion). */
export interface ComputerUseActionOutcome {
  readonly actionId: string;
  readonly generation: ComputerUseSessionGeneration;
  readonly dispatchedAt: number;
  readonly outcome:
    | "succeeded"
    | "failed"
    | "uncertain"
    | "rejected"
    | "cancelled";
  readonly verification?:
    | { readonly verified: true }
    | { readonly verified: false; readonly reason: string };
  readonly errorCode?: ComputerUseErrorCode;
}

/** Host-minted authorization grant (design §10.3). Never model-supplied. */
export interface ComputerUseActionGrant {
  readonly sessionId: string;
  readonly generation: ComputerUseSessionGeneration;
  readonly actionId: string;
  /** SHA-256 of the normalized action payload. */
  readonly actionHash: string;
  readonly targetHandle: ComputerUseTargetHandle;
  readonly observationId: ComputerUseObservationId;
  readonly actionClass: ComputerUseActionClass;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

/** Input to grant validation — the action exactly as it will be dispatched. */
export interface ComputerUseActionRequest {
  /** Audit R05: caller-supplied idempotency key deduplicated by the supervisor. */
  readonly actionId?: string;
  readonly actionKind: ComputerUseActionKind;
  readonly targetHandle: ComputerUseTargetHandle;
  readonly observationId: ComputerUseObservationId;
  readonly point?: { readonly x: number; readonly y: number };
  readonly text?: string;
  readonly key?: string;
  readonly modifiers?: readonly string[];
  /** T01b: pointer button for click gestures (default left). */
  readonly button?: "left" | "middle" | "right";
  /** T01b: scroll direction and bounded amount in wheel units (1..MAX). */
  readonly direction?: "up" | "down" | "left" | "right";
  readonly amount?: number;
  /**
   * T01b: the destination handle of a drag — a second host-minted handle
   * from the SAME observation. The supervisor validates both endpoints.
   */
  readonly toHandle?: ComputerUseTargetHandle;
}

/** Maximum scroll units per action (bounded input, design §6.1). */
export const COMPUTER_USE_MAX_SCROLL_AMOUNT = 10;

/** One dispatched action recorded for audit/trace. */
export interface ComputerUseActionRecord {
  readonly actionId: string;
  readonly sessionId: string;
  readonly generation: ComputerUseSessionGeneration;
  readonly request: ComputerUseActionRequest;
  readonly actionClass: ComputerUseActionClass;
  readonly grantIssuedAt: number;
  readonly outcome: ComputerUseActionOutcome;
}

/** Renderer-visible session snapshot. No paths, argv, or image bytes. */
export interface ComputerUseSessionSummary {
  readonly sessionId: string;
  readonly state: ComputerUseSessionState;
  readonly generation: ComputerUseSessionGeneration;
  readonly targetWindow: ComputerUseWindowInfo | null;
  readonly plannerMode: ComputerUsePlannerMode;
  readonly groundingModelRuntimeId: string | null;
  /** T08: when true, the supervisor auto-pauses after every dispatched action. */
  readonly stepThrough?: boolean;
  readonly startedAt: number;
  readonly updatedAt: number;
  readonly stopHotkey: string | null;
}

/** Grounding readiness computed from runtime+model statuses (design §7.8). */
export type GroundingReadiness =
  | "unsupported_target"
  | "insufficient_memory"
  | "not_installed"
  | "runtime_required"
  | "model_required"
  | "model_incompatible"
  | "installing"
  | "ready"
  | "update_available"
  | "repair_required";

/**
 * The user's explicit consent to send target-window crops to a planner
 * provider (audit B14). Bound to the exact provider/model and the policy
 * text revision that was shown; any change makes the consent stale.
 */
export interface VisualPlannerConsent {
  readonly provider: string;
  readonly modelId: string;
  readonly policyRevision: string;
  /** Monotonic grant time (ms); recorded with every attachment decision. */
  readonly grantedAt: number;
}

/** User-facing Computer Use settings (validated with Zod at load). */
export interface ComputerUseSettings {
  readonly localVisionEnabled: boolean;
  /** Selected grounding model runtime id; only installed+compatible ids. */
  readonly groundingModelRuntimeId: string | null;
  readonly visualPlannerEnabled: boolean;
  /** Consent the visual planner enablement is bound to (null = never granted). */
  readonly visualPlannerConsent: VisualPlannerConsent | null;
  /**
   * T05: the hosted chat model the user selected for screenshots in hosted
   * mode (the hosted model is otherwise chosen per chat request). Consent
   * must name it; null = no model chosen, so the planner cannot be enabled.
   */
  readonly visualPlannerModelId: string | null;
  /**
   * T05 / CU-PERM-02: independent input permission. Off = locate-only (the
   * session may observe and find but never dispatch). Defaults to true.
   */
  readonly inputEnabled: boolean;
  /** Electron accelerator with at least two modifiers (open decision 8). */
  readonly stopHotkey: string;
  readonly debugCaptureEnabled: boolean;
  readonly debugRetentionDays: number;
}

export const DEFAULT_COMPUTER_USE_STOP_HOTKEY = "Ctrl+Alt+Shift+S";

export const DEFAULT_COMPUTER_USE_SETTINGS: ComputerUseSettings = {
  localVisionEnabled: false,
  groundingModelRuntimeId: null,
  visualPlannerEnabled: false,
  visualPlannerConsent: null,
  visualPlannerModelId: null,
  inputEnabled: true,
  stopHotkey: DEFAULT_COMPUTER_USE_STOP_HOTKEY,
  debugCaptureEnabled: false,
  debugRetentionDays: 14,
};

/** Measurement harness metric names (design §10.5.5). */
export type ComputerUseMetricName =
  | "stop_acknowledgment_ms"
  | "last_input_after_stop_ms"
  | "stop_completion_ms"
  | "overlay_display_ms"
  | "observation_latency_ms"
  | "grounding_latency_warm_ms"
  | "worker_cold_start_ms";

/** One recorded measurement sample. */
export interface ComputerUseMeasurement {
  readonly metric: ComputerUseMetricName;
  readonly sessionId: string;
  readonly startedAt: number;
  readonly endedAt: number;
  readonly durationMs: number;
}

/* ------------------------------------------------------------------------- */
/* Grounding worker protocol (design §5.6). Image bytes travel as ArrayBuffer */
/* over the worker port and are never logged.                                */
/* ------------------------------------------------------------------------- */

/** Worker load request: identity + resolved paths from the main process. */
export interface GroundingWorkerLoadRequest {
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly runtimeRoot: string;
  readonly runtimeVersion: string;
  readonly modelRoot: string;
  readonly modelVersion: string;
  readonly preferredProviders: readonly string[];
  readonly calibration: {
    readonly ambiguityRatio: number;
    readonly absenceThreshold: number;
  };
  /** Maximum model-input pixels (pixel budget; runtime parameter). */
  readonly maxPixels: number;
  /**
   * Audit R06: the validated identity tuple of the canonical manifest. The
   * worker binds the on-disk `manifest.json` and the calibration above to it.
   */
  readonly modelIdentity?: {
    readonly groundingContractVersion: number;
    readonly groundingAdapterId: string;
    readonly groundingAdapterVersion: string;
    readonly modelArchitecture: string;
    readonly preprocessingRevision: string;
    readonly decodingRevision: string;
    readonly calibrationRevision: string;
  };
}

/** Worker load reply: effective capabilities after probing. */
export interface GroundingWorkerLoadResult {
  readonly adapterId: string;
  readonly provider: string;
  readonly availableProviders: readonly string[];
  readonly loadMs: number;
  readonly memoryEstimateBytes: number;
  /** Immutable identity every later result must repeat (audit B09). */
  readonly identity: GroundingModelIdentity;
}

/** One grounding request. Single in flight; queue depth 1. */
export interface GroundingWorkerGroundRequest {
  readonly requestKey: string;
  readonly generation: ComputerUseSessionGeneration;
  readonly observationId: ComputerUseObservationId;
  /** Raw image bytes, transferred (never copied, never logged). */
  readonly imageBytes: ArrayBuffer;
  readonly imageWidth: number;
  readonly imageHeight: number;
  readonly targetDescription: string;
  readonly crop?: ComputerUseRect;
  /** Runtime pixel budget for this call (latency lever, not identity). */
  readonly maxPixels: number;
}

/** Typed worker failures (shared error meanings across OS adapters). */
export type GroundingWorkerErrorCode =
  | "adapter_not_found"
  | "model_not_ready"
  | "backend_unavailable"
  | "request_invalid"
  | "output_invalid"
  | "cancelled"
  | "timeout"
  | "memory";

export interface GroundingWorkerError {
  readonly requestKey: string;
  readonly code: GroundingWorkerErrorCode;
  readonly message: string;
}

export type GroundingWorkerInboundMessage =
  | { readonly type: "load"; readonly payload: GroundingWorkerLoadRequest }
  | { readonly type: "ground"; readonly payload: GroundingWorkerGroundRequest }
  | { readonly type: "cancel"; readonly requestKey: string }
  | { readonly type: "unload" };

export type GroundingWorkerOutboundMessage =
  | {
      readonly type: "loaded";
      readonly payload: GroundingWorkerLoadResult;
    }
  | {
      readonly type: "result";
      readonly payload: GroundingResult;
    }
  | {
      readonly type: "error";
      readonly payload: GroundingWorkerError;
    }
  | { readonly type: "unloaded" };

/** Adapter capabilities declared at registration (design §5.9.1). */
export interface GroundingAdapterCapabilities {
  readonly id: string;
  readonly version: string;
  readonly architecture: string;
  readonly contractVersion: number;
  readonly supportsCrops: boolean;
  readonly supportsAttentionGrid: boolean;
  readonly maxImagePixels: number;
  readonly requiredFiles: readonly string[];
}

/* ------------------------------------------------------------------------- */
/* Host-side controller/adapter seams. Implementations live in the services; */
/* these interfaces keep the supervisor testable without a desktop.          */
/* ------------------------------------------------------------------------- */

/**
 * Desktop backend seam (Windows-MCP now, macOS helper in Phase 3). The
 * adapter observes the OS and executes authorized input; it is stateless
 * with respect to authority (design §10.1).
 */
/** Correlation context the supervisor passes to every observation (audit B02). */
export interface ComputerUseObserveContext {
  readonly sessionId: string;
  readonly generation: ComputerUseSessionGeneration;
  /** Host-minted id of this observation call; the reply must carry it back. */
  readonly requestId: string;
}

/** Audit R05: host-checked geometry of one resolved endpoint, in capture pixels. */
export interface ComputerUseResolvedTargetBinding {
  readonly capturePoint: { readonly x: number; readonly y: number };
  readonly region: ComputerUseRect;
  readonly observationId: ComputerUseObservationId;
}

/** Negotiated backend capability snapshot reported by a live desktop adapter (R05). */
export interface ComputerUseNegotiatedCapabilities {
  readonly backendVersion: string;
  readonly protocolVersion: string;
  readonly contractVersion: number;
  readonly capture?: boolean;
  readonly dispatch?: boolean;
  readonly supportedActions: readonly string[];
  readonly permissions?: Readonly<Record<string, string>>;
  readonly displaySupport?: { readonly multiMonitor: boolean; readonly mixedDpi: boolean };
  readonly grounder?: { readonly state: string; readonly provider: string };
  readonly plannerMode?: "local_only" | "visual_planner";
}

export interface ComputerUseDesktopAdapter {
  /** Optional negotiated readiness/capabilities probe (audit R05). */
  capabilities?(): Promise<ComputerUseNegotiatedCapabilities>;
  listWindows(): Promise<ComputerUseWindowInfo[]>;
  /**
   * Capture the target window. The reply's `metadata.generation` and
   * `requestId` must echo `context` so the supervisor can prove the evidence
   * belongs to this call (audit B02).
   */
  observe(
    targetWindowId: string,
    context?: ComputerUseObserveContext
  ): Promise<ComputerUseObservation>;
  dispatchInput(
    action: ComputerUseActionRequest,
    context: {
      readonly sessionId: string;
      readonly generation: ComputerUseSessionGeneration;
      readonly actionId: string;
      /** Audit R05: the supervisor's checked endpoints travel with the action. */
      readonly resolvedTarget?: ComputerUseResolvedTargetBinding;
      readonly resolvedDestinationTarget?: ComputerUseResolvedTargetBinding;
    }
  ): Promise<{
    readonly dispatchedAt: number;
    readonly uncertain?: boolean;
    readonly verification?: "satisfied" | "unsatisfied" | "unknown";
    readonly postObservationId?: string;
  }>;
  /** Optional post-action state check (adapter/verification service). */
  verify?(
    action: ComputerUseActionRequest,
    generation: ComputerUseSessionGeneration
  ): Promise<boolean>;
  /** Release backend resources on session stop. */
  dispose?(): Promise<void>;
  /**
   * Release any keys/buttons the backend may still be holding, before
   * `dispose` (audit B01: held-input cleanup on stop). Deadline-bounded by
   * the supervisor; process-tree escalation remains the adapter owner's.
   */
  releaseHeldInput?(): Promise<void>;
}

/** Stop-hotkey lifecycle seam (design §10.5.1). */
export interface ComputerUseStopController {
  /**
   * Register the session's stop hotkey. Returns the registered accelerator,
   * or null when registration failed (session must not start).
   */
  register(sessionId: string): Promise<string | null>;
  unregister(sessionId: string): Promise<void>;
  /** Trigger the stop path as the hotkey callback would. */
  triggerStop(sessionId: string): void;
}

/** Pre-dispatch safety verdict (design §10.5.3/§10.5.4). */
export interface ComputerUseSafetyVerdict {
  readonly allowed: boolean;
  readonly errorCode?: ComputerUseErrorCode;
  readonly reason?: string;
}

/** Safety pre-check seam: own-window, elevation, focus, hotkey-chord rules. */
export interface ComputerUseSafetyController {
  /**
   * Session-start gate (audit A05): host elevation, own-window target, and
   * any other release-critical precondition. Rejection blocks the session.
   */
  preStartCheck(target: ComputerUseWindowInfo): Promise<ComputerUseSafetyVerdict>;
  preDispatchCheck(input: {
    readonly sessionId: string;
    readonly generation: ComputerUseSessionGeneration;
    readonly request: ComputerUseActionRequest;
    readonly target: ComputerUseResolvedTarget;
    /** Audit R04: destination target for drag actions so safety validates both ends. */
    readonly destinationTarget?: ComputerUseResolvedTarget;
    /** Session's selected window (audit F02: foreground/scope enforcement). */
    readonly targetWindowId: string;
  }): Promise<ComputerUseSafetyVerdict>;
}

/** Grant authority seam (host-minted grants only). */
export interface ComputerUseActionAuthorizationLike {
  mint(input: {
    sessionId: string;
    generation: ComputerUseSessionGeneration;
    request: ComputerUseActionRequest;
    actionClass: ComputerUseActionClass;
    observationId: string;
    /** Host-generated action id; the service rejects duplicates. */
    actionId?: string;
    now?: number;
  }): ComputerUseActionGrant;
  validate(
    actionId: string,
    expected: {
      sessionId: string;
      generation: ComputerUseSessionGeneration;
      request: ComputerUseActionRequest;
    },
    now?: number
  ): ComputerUseActionGrant;
  consume(actionId: string): void;
  invalidateGeneration(generation: ComputerUseSessionGeneration): number;
}
