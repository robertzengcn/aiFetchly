/**
 * Contract desktop adapter (design §§3–5, 9–10; T01).
 *
 * The host side of the pinned desktop contract owned by the plugin
 * (`contracts/desktop/{observation,action,error,capabilities}-v1`). A private
 * stdio backend implements the narrow `DesktopBackendTransport`; this module
 * owns everything the supervisor needs so the backend never speaks host
 * types directly:
 *
 *  - intake of the wire observation (strict shape, correlated by generation
 *    and window against the requesting context, B02) into the supervisor's
 *    `ComputerUseObservation`;
 *  - host action kinds → the contract's typed actions (gestures the contract
 *    cannot express from one handle are refused, never guessed);
 *  - wire outcomes and errors → dispatch timestamps or the shared
 *    `ComputerUseError` codes, with the backend's correlation id preserved.
 *
 * Electron-free and transport-agnostic; verified against the plugin's own
 * fixtures.
 */
import { z } from "zod";
import {
  ComputerUseError,
  type ComputerUseActionRequest,
  type ComputerUseDesktopAdapter,
  type ComputerUseErrorCode,
  type ComputerUseObserveContext,
  type ComputerUseObservation,
  type ComputerUseResolvedTargetBinding,
  type ComputerUseUiElement,
  type ComputerUseWindowInfo,
} from "@/entityTypes/computerUseTypes";
import { TARGET_TTL_MS } from "@/service/computerUse/ComputerUseSupervisor";
import { COMPUTER_USE_MAX_SCROLL_AMOUNT } from "@/entityTypes/computerUseTypes";

/* ------------------------------ wire schemas ------------------------------ */

const rectSchema = z
  .object({
    x: z.number(),
    y: z.number(),
    w: z.number().positive(),
    h: z.number().positive(),
  })
  .strict();
const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

const windowRecordSchema = z
  .object({
    id: z.string().min(1).max(256),
    title: z.string().max(200),
    processId: z.number().int().min(0),
    processName: z.string().max(200).optional(),
    frame: rectSchema,
  })
  .strict();

const axElementSchema = z
  .object({
    role: z.string().min(1).max(64),
    name: z.string().max(500).optional(),
    value: z.string().max(2000).optional(),
    frame: rectSchema.optional(),
    children: z.array(z.number().int()).max(200).optional(),
  })
  .strict();

const wireObservationSchema = z
  .object({
    metadata: z
      .object({
        id: z.string().min(1).max(128),
        sessionId: z.string().min(1).max(128),
        sessionGeneration: z.number().int().min(0),
        requestId: z.string().min(1).max(128).optional(),
        capturedAt: z.string().datetime({ offset: true }),
        targetWindowId: z.string().min(1).max(256),
        displayConfigurationVersion: z.string().min(1).max(128),
        executorUnits: z.enum(["desktop_physical_pixels", "desktop_logical_points"]),
        captureWidthPx: z.number().int().min(1).max(32768),
        captureHeightPx: z.number().int().min(1).max(32768),
        plannerMode: z.enum(["local_only", "visual_planner"]),
        plannerImageAttached: z.boolean(),
        imageSha256: sha256Hex,
        downsampling: z
          .object({
            originalWidthPx: z.number().int().min(1),
            originalHeightPx: z.number().int().min(1),
            method: z.enum(["none", "lanczos", "bilinear", "area", "unknown"]),
          })
          .strict()
          .optional(),
      })
      .strict(),
    state: z
      .object({
        windows: z.array(windowRecordSchema).max(64),
        focusedWindowId: z.string().max(256).optional(),
        foregroundOwner: z.string().max(256).optional(),
        axTree: z
          .object({
            elementCount: z.number().int().min(0).max(5000),
            truncated: z.boolean(),
            elements: z.array(axElementSchema).max(5000),
          })
          .strict()
          .optional(),
      })
      .strict(),
  })
  .strict();

const wireTargetHandle = z.string().min(1).max(128);
const wireTypedActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), targetHandle: wireTargetHandle, button: z.enum(["left", "right", "middle"]).optional(), count: z.number().int().min(1).optional() }).strict(),
  z.object({ kind: z.literal("type"), targetHandle: wireTargetHandle.optional(), text: z.string().min(1).max(10_000) }).strict(),
  z.object({ kind: z.literal("scroll"), targetHandle: wireTargetHandle, direction: z.enum(["up", "down", "left", "right"]), amount: z.number().int().min(1) }).strict(),
  z.object({ kind: z.literal("move"), targetHandle: wireTargetHandle }).strict(),
  z.object({ kind: z.literal("drag"), fromHandle: wireTargetHandle, toHandle: wireTargetHandle }).strict(),
  z.object({ kind: z.literal("keys"), targetHandle: wireTargetHandle.optional(), combo: z.string().min(1).max(50) }).strict(),
]);

const wireOutcomeSchema = z
  .object({
    actionId: z.string().min(1).max(128),
    state: z.enum(["not_dispatched", "dispatched", "failed", "uncertain"]),
    verification: z.enum(["satisfied", "unsatisfied", "unknown"]),
    postObservationId: z.string().max(128).optional(),
    errorCode: z.string().min(1).optional(),
    dispatchedAt: z.string().datetime({ offset: true }).optional(),
  })
  .strict();

const wireErrorSchema = z
  .object({
    errorCode: z.string().min(1),
    message: z.string().min(1),
    stage: z.enum(["startup", "initialization", "readiness", "observation", "grounding", "dispatch", "completion", "cancellation", "shutdown"]),
    retryClass: z.enum(["none", "retry_same", "retry_after_reobserve", "handoff"]),
    correlationId: z.string().min(1),
    reason: z.enum(["elevated_window", "own_window", "protected_view", "unsupported_app", "unsupported_display"]).optional(),
  })
  .strict();

/* ------------------------------ public types ------------------------------ */

export type WireObservation = z.infer<typeof wireObservationSchema>;
export type WireWindowRecord = z.infer<typeof windowRecordSchema>;
export type WireTypedAction = z.infer<typeof wireTypedActionSchema>;
export type WireActionOutcome = z.infer<typeof wireOutcomeSchema>;
export type WireError = z.infer<typeof wireErrorSchema>;
export type WireCapabilities = {
  backendVersion: string;
  protocolVersion: string;
  contractVersion: number;
  capture?: boolean;
  dispatch?: boolean;
  supportedActions: readonly string[];
  permissions?: Readonly<Record<string, string>>;
  displaySupport?: { readonly multiMonitor: boolean; readonly mixedDpi: boolean };
  grounder?: { readonly state: string; readonly provider: string };
  plannerMode?: "local_only" | "visual_planner";
};

export interface DesktopResolvedTargetBinding {
  readonly capturePoint: { readonly x: number; readonly y: number };
  readonly region: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly observationId: string;
}

export interface DesktopDispatchContext {
  readonly sessionId: string;
  readonly sessionGeneration: number;
  readonly actionId: string;
  readonly resolvedTarget?: DesktopResolvedTargetBinding;
  readonly resolvedDestinationTarget?: DesktopResolvedTargetBinding;
}

/**
 * The private backend's transport: a stdio MCP session (the plugin's
 * reviewed-subset server) implements this; nothing else crosses the seam.
 */
export interface DesktopBackendTransport {
  capabilities(): Promise<WireCapabilities>;
  listWindows(): Promise<readonly WireWindowRecord[]>;
  observe(request: {
    targetWindowId: string;
    sessionId?: string;
    sessionGeneration?: number;
    requestId?: string;
  }): Promise<WireObservation>;
  dispatch(action: WireTypedAction, context?: DesktopDispatchContext): Promise<WireActionOutcome>;
  releaseHeldInput?(): Promise<void>;
  dispose(): Promise<void>;
}

/* ------------------------------ normalization ------------------------------ */

const MAX_STRUCTURED_TEXT_CHARS = 8_000;
const MAX_OBSERVATION_ELEMENTS = 2_000;

function contractInvalid(message: string): ComputerUseError {
  return new ComputerUseError("unknown_error", `Desktop contract violation: ${message}`);
}

/** Shared error codes: identical names pass through, the rest are mapped. */
const WIRE_ERROR_CODE_MAP: Readonly<Record<string, ComputerUseErrorCode>> = {
  ai_disabled: "ai_disabled",
  permission_required: "permission_denied",
  action_not_authorized: "permission_denied",
  desktop_busy: "desktop_busy",
  unsupported_target: "unsupported_target",
  unsupported_display_configuration: "unsupported_target",
  runtime_not_ready: "backend_unavailable",
  model_not_ready: "model_not_ready",
  target_not_found: "target_not_found",
  target_ambiguous: "target_ambiguous",
  invalid_grounding_output: "unknown_error",
  stale_observation: "target_stale",
  focus_changed: "target_stale",
  action_cancelled: "execution_uncertain",
  execution_uncertain: "execution_uncertain",
  verification_failed: "verification_failed",
  backend_unavailable: "backend_unavailable",
  resource_limit: "unknown_error",
  protocol_mismatch: "unknown_error",
  planner_mode_unavailable: "planner_mode_unavailable",
  stop_hotkey_unavailable: "stop_hotkey_unavailable",
  host_elevated: "host_elevated",
  elevated_window: "elevated_window",
  own_window: "own_window",
};

/** The contract's closed `errorCode` set (desktop/error-v1). */
const WIRE_ERROR_CODES: ReadonlySet<string> = new Set([
  "ai_disabled", "permission_required", "desktop_busy", "unsupported_target",
  "unsupported_display_configuration", "runtime_not_ready", "model_not_ready",
  "target_not_found", "target_ambiguous", "invalid_grounding_output", "stale_observation",
  "focus_changed", "action_not_authorized", "action_cancelled", "execution_uncertain",
  "verification_failed", "backend_unavailable", "resource_limit", "protocol_mismatch",
  "planner_mode_unavailable", "stop_hotkey_unavailable", "host_elevated",
]);

/** A `reason` refines its error code into the specific host code (error-v1 `reason`). */
const WIRE_REASON_CODE_MAP: Readonly<Record<string, ComputerUseErrorCode>> = {
  elevated_window: "elevated_window",
  own_window: "own_window",
  protected_view: "unsupported_target",
  unsupported_app: "unsupported_target",
  unsupported_display: "unsupported_target",
};

/** Filesystem paths never belong in a model- or user-facing message. */
const PATH_LEAK_PATTERN = /[A-Za-z]:\\|\/(?:Users|home|etc|private|tmp)\//;

/**
 * Wire error → shared host error; the correlation id always travels along.
 * Refuses anything outside the contract: an unknown errorCode, or a message
 * that leaks a filesystem path (safe messages only).
 */
export function normalizeWireError(error: WireError): ComputerUseError {
  const parsed = wireErrorSchema.safeParse(error);
  if (!parsed.success) {
    return contractInvalid(`malformed backend error (${JSON.stringify(error).slice(0, 200)})`);
  }
  if (!WIRE_ERROR_CODES.has(error.errorCode)) {
    return contractInvalid(`backend error code '${error.errorCode}' is outside error-v1 [protocol_mismatch]`);
  }
  if (PATH_LEAK_PATTERN.test(error.message)) {
    // Never surface the leaked text; the correlation id is enough to investigate.
    return contractInvalid(`backend error message leaks a filesystem path [${error.correlationId}]`);
  }
  const reasonCode = error.reason !== undefined ? WIRE_REASON_CODE_MAP[error.reason] : undefined;
  const code = reasonCode ?? WIRE_ERROR_CODE_MAP[error.errorCode] ?? "unknown_error";
  return new ComputerUseError(code, `${error.message} [${error.errorCode}; ${error.stage}; ${error.correlationId}]`);
}

/** Whatever a transport throws becomes a shared ComputerUseError. */
export function normalizeTransportError(error: unknown): ComputerUseError {
  if (error instanceof ComputerUseError) return error;
  if (typeof error === "object" && error !== null && "errorCode" in error && "correlationId" in error) {
    return normalizeWireError(error as WireError);
  }
  return new ComputerUseError(
    "backend_unavailable",
    `Desktop backend failure: ${error instanceof Error ? error.message : String(error)}`
  );
}

export function normalizeWindows(records: readonly unknown[]): ComputerUseWindowInfo[] {
  const out: ComputerUseWindowInfo[] = [];
  for (const record of records) {
    const parsed = windowRecordSchema.safeParse(record);
    if (!parsed.success) {
      throw contractInvalid(`malformed window record (${parsed.error.issues[0]?.message ?? "?"})`);
    }
    const w = parsed.data;
    out.push({
      windowId: w.id,
      title: w.title,
      processName: w.processName ?? "",
      processId: w.processId,
      bounds: { x: w.frame.x, y: w.frame.y, width: w.frame.w, height: w.frame.h },
    });
  }
  return out;
}

export interface NormalizeObservationOptions {
  readonly expectedWindowId: string;
  readonly expectedSessionId?: string;
  readonly expectedGeneration?: number;
  readonly requestId?: string;
  readonly expiresAfterMs?: number;
}

/**
 * Wire observation → supervisor observation. The document must satisfy the
 * pinned contract, name its target window and match the requesting
 * generation; everything the supervisor needs for B02 correlation is stamped.
 */
export function normalizeObservation(
  wire: unknown,
  options: NormalizeObservationOptions
): ComputerUseObservation {
  const parsed = wireObservationSchema.safeParse(wire);
  if (!parsed.success) {
    throw contractInvalid(`malformed observation (${parsed.error.issues[0]?.path.join(".")}: ${parsed.error.issues[0]?.message})`);
  }
  const doc = parsed.data;
  assertObservationCorrelated(doc, options);
  const capturedAt = Date.parse(doc.metadata.capturedAt);
  if (!Number.isFinite(capturedAt)) {
    throw contractInvalid("capturedAt is not a valid timestamp");
  }
  const target = doc.state.windows.find((w) => w.id === doc.metadata.targetWindowId);
  if (!target) {
    throw contractInvalid("observation does not describe its target window");
  }
  const tree = doc.state.axTree;
  return {
    metadata: observationMetadata(doc, target, capturedAt, options),
    structuredText: renderStructuredText(tree),
    elements: observationElements(tree),
  };
}

/** Correlation (audit B02/R05): verify window, session, generation, and wire requestId. */
function assertObservationCorrelated(doc: WireObservation, options: NormalizeObservationOptions): void {
  const meta = doc.metadata;
  if (meta.targetWindowId !== options.expectedWindowId) {
    throw new ComputerUseError(
      "target_stale",
      `Observation names a different target window (${meta.targetWindowId} ≠ ${options.expectedWindowId})`
    );
  }
  if (options.expectedSessionId !== undefined && meta.sessionId !== options.expectedSessionId) {
    throw new ComputerUseError(
      "target_stale",
      `Observation belongs to a different session (${meta.sessionId} ≠ ${options.expectedSessionId})`
    );
  }
  if (options.expectedGeneration !== undefined && meta.sessionGeneration !== options.expectedGeneration) {
    throw new ComputerUseError(
      "target_stale",
      `Observation was captured for generation ${meta.sessionGeneration}, not ${options.expectedGeneration}`
    );
  }
  if (
    options.requestId !== undefined &&
    meta.requestId !== undefined &&
    meta.requestId !== options.requestId
  ) {
    throw new ComputerUseError(
      "target_stale",
      `Observation echoes a different requestId (${meta.requestId} ≠ ${options.requestId})`
    );
  }
}

function observationMetadata(
  doc: WireObservation,
  target: WireWindowRecord,
  capturedAt: number,
  options: NormalizeObservationOptions
): ComputerUseObservation["metadata"] {
  const meta = doc.metadata;
  const resolvedRequestId = meta.requestId ?? options.requestId;
  return {
    observationId: meta.id,
    generation: meta.sessionGeneration,
    ...(resolvedRequestId !== undefined ? { requestId: resolvedRequestId } : {}),
    capturedAt,
    targetWindowId: meta.targetWindowId,
    foregroundWindowId: doc.state.focusedWindowId ?? null,
    targetBounds: { x: target.frame.x, y: target.frame.y, width: target.frame.w, height: target.frame.h },
    displayConfigurationKey: meta.displayConfigurationVersion,
    expiresAt: capturedAt + (options.expiresAfterMs ?? TARGET_TTL_MS),
    executorUnits: meta.executorUnits,
    captureWidthPx: meta.captureWidthPx,
    captureHeightPx: meta.captureHeightPx,
    ...(meta.downsampling ? { downsampling: meta.downsampling } : {}),
    imageSha256: meta.imageSha256,
    // The wire names the mode `visual_planner`; the host calls it `visual`.
    plannerMode: meta.plannerMode === "visual_planner" ? "visual" : "local_only",
    plannerImageAttached: meta.plannerImageAttached,
  };
}

/** Elements without a frame cannot be targeted; keep only actionable ones, bounded. */
function observationElements(tree: WireObservation["state"]["axTree"]): ComputerUseUiElement[] {
  const elements: ComputerUseUiElement[] = [];
  if (!tree) return elements;
  for (const [index, element] of tree.elements.entries()) {
    if (elements.length >= MAX_OBSERVATION_ELEMENTS) break;
    if (!element.frame) continue;
    elements.push({
      elementId: `el-${index}`,
      role: element.role,
      name: element.name ?? "",
      bounds: { x: element.frame.x, y: element.frame.y, width: element.frame.w, height: element.frame.h },
      ...(element.value !== undefined ? { value: element.value } : {}),
    });
  }
  return elements;
}

/** Bounded, untrusted text rendering of the AX tree for the planner. */
function renderStructuredText(tree: WireObservation["state"]["axTree"]): string {
  if (!tree) return "";
  const lines: string[] = [];
  let length = 0;
  const marker = `(truncated: N of ${tree.elementCount} elements)`;
  // Reserve room for the truncation marker so the whole text stays bounded.
  const budget = MAX_STRUCTURED_TEXT_CHARS - marker.length - 1;
  for (const element of tree.elements) {
    const line = `${element.role}${element.name ? ` "${element.name}"` : ""}${element.value ? ` = ${element.value}` : ""}`;
    if (length + line.length + 1 > budget) break;
    lines.push(line);
    length += line.length + 1;
  }
  if (tree.truncated || lines.length < tree.elements.length) {
    lines.push(`(truncated: ${lines.length} of ${tree.elementCount} elements)`);
  }
  return lines.join("\n");
}

/**
 * Host action → contract typed action. A drag needs two handles and a typed
 * gesture needs text; a request that cannot be expressed is refused so the
 * backend never receives a guess.
 */
export function toWireAction(request: ComputerUseActionRequest): WireTypedAction {
  const handle = request.targetHandle;
  switch (request.actionKind) {
    case "click":
      return { kind: "click", targetHandle: handle, button: request.button ?? "left", count: 1 };
    case "double_click":
      return { kind: "click", targetHandle: handle, button: request.button ?? "left", count: 2 };
    case "right_click":
      return { kind: "click", targetHandle: handle, button: "right", count: 1 };
    case "type_text":
      return wireTypeAction(handle, request.text);
    case "scroll":
      return wireScrollAction(handle, request);
    case "move_pointer":
      return { kind: "move", targetHandle: handle };
    case "drag":
      return wireDragAction(handle, request.toHandle);
    case "key":
    case "hotkey":
      return wireKeysAction(handle, request);
    default:
      throw contractInvalid(`unsupported action kind "${String((request as { actionKind: unknown }).actionKind)}"`);
  }
}

function wireTypeAction(handle: string, text: string | undefined): WireTypedAction {
  if (!text || text.length === 0) {
    throw new ComputerUseError("coordinates_invalid", "type_text requires text");
  }
  return { kind: "type", targetHandle: handle, text };
}

/** T01b: real bounded scroll — the caller's direction and amount, never a hardcoded unit. */
function wireScrollAction(handle: string, request: ComputerUseActionRequest): WireTypedAction {
  const amount = request.amount ?? 1;
  if (!Number.isInteger(amount) || amount < 1) {
    throw new ComputerUseError("coordinates_invalid", "scroll amount must be a positive integer");
  }
  return {
    kind: "scroll",
    targetHandle: handle,
    direction: request.direction ?? "down",
    amount: Math.min(amount, COMPUTER_USE_MAX_SCROLL_AMOUNT),
  };
}

/** T01b: two host-minted handles — source and destination. */
function wireDragAction(handle: string, toHandle: string | undefined): WireTypedAction {
  if (!toHandle) {
    throw new ComputerUseError(
      "coordinates_invalid",
      "drag needs a source and a destination handle; the request carries one"
    );
  }
  return { kind: "drag", fromHandle: handle, toHandle };
}

function wireKeysAction(handle: string, request: ComputerUseActionRequest): WireTypedAction {
  if (!request.key) {
    throw new ComputerUseError("coordinates_invalid", `${request.actionKind} requires a key`);
  }
  const combo = [...(request.modifiers ?? []), request.key].join("+");
  if (combo.length > 50) {
    throw new ComputerUseError("coordinates_invalid", "key combo exceeds the contract length");
  }
  return { kind: "keys", targetHandle: handle, combo };
}

/** Strict intake of a wire typed action (contract `action-v1`); throws typed on violation. */
export function parseWireTypedAction(value: unknown): WireTypedAction {
  const parsed = wireTypedActionSchema.safeParse(value);
  if (!parsed.success) {
    throw contractInvalid(`malformed typed action (${parsed.error.issues[0]?.path.join(".")}: ${parsed.error.issues[0]?.message})`);
  }
  return parsed.data;
}

export interface NormalizedWireOutcome {
  readonly dispatchedAt: number;
  readonly uncertain: boolean;
  readonly verification: "satisfied" | "unsatisfied" | "unknown";
  readonly postObservationId?: string;
}

/** Build a normalized outcome, omitting an absent postObservationId. */
function buildNormalizedOutcome(
  dispatchedAt: number,
  uncertain: boolean,
  verification: "satisfied" | "unsatisfied" | "unknown",
  postObservationId?: string
): NormalizedWireOutcome {
  return {
    dispatchedAt,
    uncertain,
    verification,
    ...(postObservationId ? { postObservationId } : {}),
  };
}

/** Require a native dispatch timestamp, with a state-specific failure. */
function requireFiniteDispatchedAt(
  state: "dispatched" | "uncertain",
  dispatchedAt: number,
  actionId: string
): number {
  if (Number.isFinite(dispatchedAt)) return dispatchedAt;
  if (state === "uncertain") {
    throw new ComputerUseError("execution_uncertain", "[execution_uncertain] Backend could not confirm dispatch");
  }
  throw contractInvalid(`dispatched outcome for ${actionId} is missing a native dispatchedAt timestamp`);
}

/**
 * Wire outcome → normalized dispatch/uncertainty facts (audit R05).
 * Never fabricates Date.now() for a missing native timestamp, never flattens
 * timestamped uncertainty into a normal dispatch, and enforces actionId match.
 */
export function normalizeOutcome(
  outcome: unknown,
  expectedActionId?: string
): NormalizedWireOutcome {
  const parsed = wireOutcomeSchema.safeParse(outcome);
  if (!parsed.success) {
    throw contractInvalid("malformed action outcome");
  }
  const o = parsed.data;
  if (expectedActionId !== undefined && o.actionId !== expectedActionId) {
    throw contractInvalid(`outcome actionId mismatch (${o.actionId} ≠ ${expectedActionId})`);
  }
  const dispatchedAt = o.dispatchedAt ? Date.parse(o.dispatchedAt) : Number.NaN;
  if (o.state === "dispatched") {
    return buildNormalizedOutcome(
      requireFiniteDispatchedAt("dispatched", dispatchedAt, o.actionId),
      false,
      o.verification,
      o.postObservationId
    );
  }
  if (o.state === "uncertain") {
    return buildNormalizedOutcome(
      requireFiniteDispatchedAt("uncertain", dispatchedAt, o.actionId),
      true,
      o.verification,
      o.postObservationId
    );
  }
  // not_dispatched / failed: typed error with the backend's code when given.
  const code = o.errorCode ? WIRE_ERROR_CODE_MAP[o.errorCode] ?? "unknown_error" : "execution_uncertain";
  throw new ComputerUseError(code, `[${code}] Backend reported ${o.state}${o.errorCode ? ` (${o.errorCode})` : ""} for ${o.actionId}`);
}

/* --------------------------------- adapter --------------------------------- */

export interface ContractDesktopAdapterOptions {
  /** Audit R05: private mapping from opaque host handles to checked target geometry. */
  readonly resolveTarget?: (handle: string) => DesktopResolvedTargetBinding | null;
}

export class ComputerUseContractDesktopAdapter implements ComputerUseDesktopAdapter {
  private lastVerified: {
    readonly targetHandle: string;
    readonly observationId: string;
    readonly generation: number;
    readonly verified: boolean;
  } | null = null;

  constructor(
    private readonly transport: DesktopBackendTransport,
    private readonly options: ContractDesktopAdapterOptions = {}
  ) {}

  async capabilities(): Promise<WireCapabilities> {
    try {
      return await this.transport.capabilities();
    } catch (error) {
      throw normalizeTransportError(error);
    }
  }

  async listWindows(): Promise<ComputerUseWindowInfo[]> {
    try {
      return normalizeWindows(await this.transport.listWindows());
    } catch (error) {
      throw normalizeTransportError(error);
    }
  }

  async observe(
    targetWindowId: string,
    context?: ComputerUseObserveContext
  ): Promise<ComputerUseObservation> {
    let wire: WireObservation;
    try {
      wire = await this.transport.observe({
        targetWindowId,
        sessionId: context?.sessionId,
        sessionGeneration: context?.generation,
        requestId: context?.requestId,
      });
    } catch (error) {
      throw normalizeTransportError(error);
    }
    return normalizeObservation(wire, {
      expectedWindowId: targetWindowId,
      expectedSessionId: context?.sessionId,
      expectedGeneration: context?.generation,
      requestId: context?.requestId,
    });
  }

  async dispatchInput(
    action: ComputerUseActionRequest,
    context: {
      readonly sessionId: string;
      readonly generation: number;
      readonly actionId: string;
      readonly resolvedTarget?: ComputerUseResolvedTargetBinding;
      readonly resolvedDestinationTarget?: ComputerUseResolvedTargetBinding;
    }
  ): Promise<{
    readonly dispatchedAt: number;
    readonly uncertain?: boolean;
    readonly verification?: "satisfied" | "unsatisfied" | "unknown";
    readonly postObservationId?: string;
  }> {
    const wireAction = toWireAction(action);
    // Audit R05: the private mapping from opaque handle to checked geometry —
    // the supervisor's resolved endpoints first, else the injected resolver.
    const resolvedTarget =
      context.resolvedTarget ?? this.options.resolveTarget?.(action.targetHandle) ?? undefined;
    const resolvedDestinationTarget =
      context.resolvedDestinationTarget ??
      (action.toHandle ? this.options.resolveTarget?.(action.toHandle) ?? undefined : undefined);
    let outcome: unknown;
    try {
      outcome = await this.transport.dispatch(wireAction, {
        sessionId: context.sessionId,
        sessionGeneration: context.generation,
        actionId: context.actionId,
        ...(resolvedTarget ? { resolvedTarget } : {}),
        ...(resolvedDestinationTarget ? { resolvedDestinationTarget } : {}),
      });
    } catch (error) {
      throw normalizeTransportError(error);
    }
    const normalized = normalizeOutcome(outcome, context.actionId);
    // Record backend-reported post-action verification evidence (satisfied ONLY
    // when accompanied by a postObservationId so injection alone never verifies).
    this.lastVerified = {
      targetHandle: action.targetHandle,
      observationId: action.observationId,
      generation: context.generation,
      verified:
        !normalized.uncertain &&
        normalized.verification === "satisfied" &&
        typeof normalized.postObservationId === "string" &&
        normalized.postObservationId.length > 0,
    };
    return normalized;
  }

  /** Audit R05: effect verifier backed by explicit post-action observation evidence. */
  async verify(action: ComputerUseActionRequest, generation: number): Promise<boolean> {
    const record = this.lastVerified;
    this.lastVerified = null;
    if (!record) return false;
    return (
      record.verified &&
      record.generation === generation &&
      record.targetHandle === action.targetHandle &&
      record.observationId === action.observationId
    );
  }

  async releaseHeldInput(): Promise<void> {
    await this.transport.releaseHeldInput?.();
  }

  async dispose(): Promise<void> {
    await this.transport.dispose();
  }
}
