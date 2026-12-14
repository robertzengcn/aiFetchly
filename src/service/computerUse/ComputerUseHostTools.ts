/**
 * Computer Use public tool surface (design §3.1; plugin `plugin/tools.md`).
 *
 * The nine model-visible tools are HOST tools implemented here over the
 * supervisor: no raw backend tool is ever exposed, `computer_act` accepts
 * opaque target handles only (raw desktop coordinates exist solely inside the
 * supervisor), and every result is a bounded record — typed errors use the
 * stable `desktop/error-v1` code set with safe messages, and action outcomes
 * are `not_dispatched | dispatched | failed | uncertain`; an `uncertain`
 * outcome is never retried automatically (PRD §6.1).
 *
 * `computer_find` is accessibility-first: a described control is located in
 * the CURRENT observation's elements; a vision grounder (when ready) is an
 * optional fallback seam. Electron-free; the supervisor surface is injected.
 */
import { z } from "zod";
import {
  COMPUTER_USE_SESSION_ID_PATTERN,
  ComputerUseError,
  type ComputerUseActionOutcome,
  type ComputerUseActionRequest,
  type ComputerUseObservation,
  type ComputerUseRect,
  type ComputerUseSessionSummary,
} from "@/entityTypes/computerUseTypes";
import {
  evaluatePermission,
  type ComputerUsePermissionState,
} from "@/service/computerUse/ComputerUsePermissions";
import type { ImageModelArtifact } from "@/entityTypes/aiImageAttachmentToolTypes";

export const COMPUTER_USE_TOOL_NAMES = [
  "computer_capabilities",
  "computer_start_session",
  "computer_observe",
  "computer_find",
  "computer_act",
  "computer_verify",
  "computer_request_handoff",
  "computer_resume_after_handoff",
  "computer_stop_session",
] as const;

export type ComputerUseToolName = (typeof COMPUTER_USE_TOOL_NAMES)[number];

export function isComputerUseToolName(name: string): name is ComputerUseToolName {
  return (COMPUTER_USE_TOOL_NAMES as readonly string[]).includes(name);
}

/** What `computer_capabilities` reports (bounded, no paths). */
export interface ComputerUseCapabilitiesInfo {
  readonly available: boolean;
  readonly backendVersion?: string;
  readonly protocolVersion?: string;
  readonly contractVersion?: number;
  readonly supportedActions: readonly string[];
  readonly permissions?: Readonly<Record<string, string>>;
  readonly grounder: { readonly state: string; readonly provider: string };
  readonly plannerMode: string;
  readonly displaySupport: { readonly multiMonitor: boolean; readonly mixedDpi: boolean };
}

export interface ComputerUseFindResult {
  readonly targetHandle: string;
  readonly source: "accessibility" | "vision";
}

/**
 * Audit R05: the published contract (`public-tools-v1.schema.json`) names tool
 * inputs in camelCase while the original host implementation accepted only
 * snake_case. Both spellings are accepted and normalized before validation.
 */
const INPUT_KEY_ALIASES: Readonly<Record<string, string>> = {
  sessionId: "session_id",
  observationId: "observation_id",
  targetHandle: "target_handle",
  targetDescription: "target_description",
  expectedState: "expected_state",
  targetWindowId: "target_window_id",
  targetRef: "target_window_id",
  actionId: "action_id",
  toHandle: "to_handle",
};

function normalizeInputKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeInputKeys(item));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const canonical = INPUT_KEY_ALIASES[key] ?? key;
    if (out[canonical] !== undefined) {
      // Both spellings supplied: ambiguous input is refused, never guessed.
      return { __ambiguous_input__: true };
    }
    out[canonical] = normalizeInputKeys(nested);
  }
  return out;
}

/** Caller identity threaded from ToolExecutor into public Computer Use tools (audit R04). */
export interface ComputerUseToolContext {
  readonly conversationId?: string;
}

/** The supervisor surface the tools need (injected by the composition). */
export interface ComputerUseHostToolDeps {
  readonly capabilities: () => ComputerUseCapabilitiesInfo;
  startSession(
    input: { readonly targetWindowId: string; readonly purpose?: string },
    context?: ComputerUseToolContext
  ): Promise<ComputerUseSessionSummary>;
  stopSession(sessionId: string): Promise<ComputerUseSessionSummary>;
  pauseSession(sessionId: string, reason: "handoff"): Promise<ComputerUseSessionSummary>;
  resumeSession(sessionId: string): Promise<ComputerUseSessionSummary>;
  observe(sessionId: string): Promise<ComputerUseObservation>;
  /** Audit R05: retrieve the current unexpired observation without recapturing. */
  currentObservation?: (sessionId: string) => ComputerUseObservation | null;
  registerAccessibilityTarget(
    sessionId: string,
    observationId: string,
    capturePoint: { readonly x: number; readonly y: number },
    region: ComputerUseRect
  ): { readonly handle: string };
  /** Optional vision fallback for `computer_find` (Phase 2 grounder). */
  findWithVision?: (
    sessionId: string,
    observationId: string,
    targetDescription: string
  ) => Promise<ComputerUseFindResult | null>;
  dispatch(
    sessionId: string,
    request: ComputerUseActionRequest,
    actionClass: "read_only" | "within_task" | "confirmation_required" | "consequential"
  ): Promise<ComputerUseActionOutcome>;
  approveTask?: (input: { readonly sessionId: string; readonly actionClasses: readonly ("read_only" | "within_task" | "confirmation_required" | "consequential")[] }) => unknown;
  /**
   * T05 / CU-PERM-02: the session's independent permissions, read live so a
   * toggle takes effect on the very next operation.
   */
  permissions(): ComputerUsePermissionState;
  /** Audit R04: verify trusted user window selection before starting via tool. */
  assertTrustedStart?: (targetWindowId: string, context?: ComputerUseToolContext) => void;
  /** Audit R04: bind session ownership to conversationId on start. */
  onSessionStarted?: (summary: ComputerUseSessionSummary, context?: ComputerUseToolContext) => void;
  /** Audit R04: verify the caller owns this session. */
  assertSessionOwner?: (sessionId: string, context?: ComputerUseToolContext) => void;
  /** Audit R04: verify explicit user confirmation before resuming from handoff. */
  assertHandoffConfirmed?: (sessionId: string) => void;
  /** Audit R04: clean up authority records when stopped. */
  onSessionStopped?: (sessionId: string) => void;
  /**
   * T05: produce bounded transient target-only visual-planner artifacts for an
   * observation ONLY when live consent, provider, and sensitivity checks pass.
   */
  buildVisualArtifacts?: (
    sessionId: string,
    observation: ComputerUseObservation
  ) => readonly ImageModelArtifact[];
}

export interface ComputerUseToolError {
  readonly errorCode: string;
  readonly message: string;
  readonly stage: string;
  readonly retryClass: "none" | "retry_same" | "retry_after_reobserve" | "handoff";
}

export type ComputerUseToolResult = Record<string, unknown>;

/** Bounded model-facing text (design §6.1 bounded observation text). */
export const MAX_STRUCTURED_TEXT_CHARS = 8_000;
export const MAX_PURPOSE_CHARS = 500;
export const MAX_EXPECTED_STATE_CHARS = 2_000;

const sessionIdSchema = z.string().regex(COMPUTER_USE_SESSION_ID_PATTERN);
const idSchema = z.string().min(1).max(200);
const actionKindSchema = z.enum(["click", "double_click", "right_click", "move_pointer", "drag", "type_text", "key", "hotkey", "scroll"]);

const toolInputSchemas = {
  computer_capabilities: z.object({}).strict(),
  computer_start_session: z.object({
    target_window_id: idSchema,
    purpose: z.string().min(1).max(MAX_PURPOSE_CHARS).optional(),
  }).strict(),
  computer_observe: z.object({ session_id: sessionIdSchema }).strict(),
  computer_find: z.object({
    session_id: sessionIdSchema,
    observation_id: idSchema,
    target_description: z.string().min(1).max(4_000),
  }).strict(),
  computer_act: z.object({
    session_id: sessionIdSchema,
    target_handle: idSchema,
    observation_id: idSchema,
    action: z.object({
      kind: actionKindSchema,
      text: z.string().min(1).max(10_000).optional(),
      key: z.string().min(1).max(50).optional(),
      modifiers: z.array(z.string().min(1).max(50)).max(4).optional(),
      button: z.enum(["left", "middle", "right"]).optional(),
      direction: z.enum(["up", "down", "left", "right"]).optional(),
      amount: z.number().int().min(1).max(10).optional(),
      to_handle: idSchema.optional(),
    })
      .strict()
      // A drag needs both endpoints up front (T01b); the supervisor validates them.
      .refine((action) => action.kind !== "drag" || action.to_handle !== undefined, {
        message: "drag requires to_handle",
        path: ["to_handle"],
      }),
    action_id: z.string().min(1).max(128),
  }).strict(),
  computer_verify: z.object({
    session_id: sessionIdSchema,
    expected_state: z.string().min(1).max(MAX_EXPECTED_STATE_CHARS),
    observation_id: idSchema.optional(),
  }).strict(),
  computer_request_handoff: z.object({
    session_id: sessionIdSchema,
    reason: z.string().min(1).max(MAX_PURPOSE_CHARS),
  }).strict(),
  computer_resume_after_handoff: z.object({ session_id: sessionIdSchema }).strict(),
  computer_stop_session: z.object({ session_id: sessionIdSchema }).strict(),
} as const;

type ToolInputs = { [K in ComputerUseToolName]: z.infer<(typeof toolInputSchemas)[K]> };

function toolError(error: ComputerUseError, stage: string): ComputerUseToolError {
  const retryClass = (() : "retry_after_reobserve" | "handoff" | "retry_same" | "none" => {
    switch (error.retry) {
      case "after_reobserve":
        return "retry_after_reobserve";
      case "after_user_action":
        return "handoff";
      case "immediate":
        return "retry_same";
      default:
        return "none";
    }
  })();
  return { errorCode: error.code, message: error.message.slice(0, 500), stage, retryClass };
}

function failed(error: ComputerUseError, stage: string): ComputerUseToolResult {
  return { error: toolError(error, stage) };
}

const TOOL_IMAGE_DATA_URI_PATTERN = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi;

function boundText(text: string): string {
  // T05: screenshots and embedded image data URIs stay out of ordinary tool JSON.
  const scrubbed = text.replace(TOOL_IMAGE_DATA_URI_PATTERN, "[image-redacted]");
  return scrubbed.length > MAX_STRUCTURED_TEXT_CHARS
    ? `${scrubbed.slice(0, MAX_STRUCTURED_TEXT_CHARS)}…`
    : scrubbed;
}

function observationRecord(observation: ComputerUseObservation): Record<string, unknown> {
  return {
    observationId: observation.metadata.observationId,
    generation: observation.metadata.generation,
    expiresAt: observation.metadata.expiresAt,
    structuredText: boundText(observation.structuredText),
    elementCount: observation.elements.length,
    // Audit R05: report the negotiated capture units and dimensions actually
    // measured by the backend, never a hardcoded value.
    executorUnits: observation.metadata.executorUnits ?? "desktop_physical_pixels",
    ...(observation.metadata.captureWidthPx !== undefined
      ? { captureWidthPx: observation.metadata.captureWidthPx }
      : {}),
    ...(observation.metadata.captureHeightPx !== undefined
      ? { captureHeightPx: observation.metadata.captureHeightPx }
      : {}),
  };
}

/**
 * Audit R05: the observation a read-only tool should inspect. The session's
 * CURRENT unexpired observation is used as-is when it exists (no recapture, so
 * handles minted against it stay valid); otherwise one is captured.
 */
async function currentOrFreshObservation(
  deps: ComputerUseHostToolDeps,
  sessionId: string
): Promise<ComputerUseObservation> {
  const current = deps.currentObservation?.(sessionId) ?? null;
  return current ?? deps.observe(sessionId);
}

/** Case-insensitive containment match of a description against element names. */
function matchElements(observation: ComputerUseObservation, description: string): readonly ComputerUseObservation["elements"][number][] {
  const needle = description.trim().toLowerCase();
  return observation.elements.filter((element) => element.name.trim().toLowerCase().includes(needle));
}

function toActionRequest(params: z.infer<typeof toolInputSchemas.computer_act>): ComputerUseActionRequest {
  const { action } = params;
  return {
    // Audit R05: the caller's action id travels for exact deduplication.
    actionId: params.action_id,
    actionKind: action.kind,
    targetHandle: params.target_handle,
    observationId: params.observation_id,
    ...(action.text !== undefined ? { text: action.text } : {}),
    ...(action.key !== undefined ? { key: action.key } : {}),
    ...(action.modifiers !== undefined ? { modifiers: action.modifiers } : {}),
    ...(action.button !== undefined ? { button: action.button } : {}),
    ...(action.direction !== undefined ? { direction: action.direction } : {}),
    ...(action.amount !== undefined ? { amount: action.amount } : {}),
    ...(action.to_handle !== undefined ? { toHandle: action.to_handle } : {}),
  };
}

/** Outcome vocabulary of the public tools (plugin `tools.md`). */
function outcomeState(outcome: ComputerUseActionOutcome["outcome"]): "not_dispatched" | "dispatched" | "failed" | "uncertain" {
  switch (outcome) {
    case "succeeded":
    case "uncertain":
      return outcome === "succeeded" ? "dispatched" : "uncertain";
    case "cancelled":
    case "rejected":
    case "failed":
      // The supervisor's `failed` is always pre-dispatch (safety, authority,
      // staleness); input that may have happened is `uncertain`, never failed.
      return "not_dispatched";
    default:
      return "not_dispatched";
  }
}

function verificationState(outcome: ComputerUseActionOutcome): "satisfied" | "unsatisfied" | "unknown" {
  if (outcome.outcome === "succeeded") return "satisfied";
  if (outcome.verification?.verified === false) return "unsatisfied";
  return "unknown";
}

/**
 * Execute one public tool. Never throws for a domain failure: the result
 * carries a typed `error` record so the model can branch on the code.
 */
type ToolHandler = (
  input: ToolInputs[ComputerUseToolName],
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
) => Promise<ComputerUseToolResult>;

/** The stage a tool's typed failure is attributed to. */
function stageOf(name: ComputerUseToolName): string {
  if (name === "computer_act") return "dispatch";
  if (name === "computer_observe" || name === "computer_find" || name === "computer_verify") return "observation";
  return "readiness";
}

function requirePermission(deps: ComputerUseHostToolDeps, operation: "observe" | "act"): void {
  const verdict = evaluatePermission(deps.permissions(), operation);
  if (!verdict.ok) {
    throw new ComputerUseError(verdict.code ?? "permission_denied", verdict.reason ?? "Operation is not permitted");
  }
}

async function capabilitiesTool(_input: ToolInputs["computer_capabilities"], deps: ComputerUseHostToolDeps): Promise<ComputerUseToolResult> {
  return { ...deps.capabilities() };
}

async function startSessionTool(
  input: ToolInputs["computer_start_session"],
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  // Audit R04: live capture/AI gate + trusted user window selection before start.
  requirePermission(deps, "observe");
  deps.assertTrustedStart?.(input.target_window_id, context);
  const summary = await deps.startSession({ targetWindowId: input.target_window_id, purpose: input.purpose }, context);
  deps.onSessionStarted?.(summary, context);
  return {
    sessionId: summary.sessionId,
    state: summary.state,
    plannerMode: summary.plannerMode ?? "local_only",
    scopedCapabilities: deps.capabilities(),
  };
}

async function observeTool(
  input: ToolInputs["computer_observe"],
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  requirePermission(deps, "observe");
  deps.assertSessionOwner?.(input.session_id, context);
  return observationRecord(await deps.observe(input.session_id));
}

/** Accessibility-first: exactly one named control mints a handle; several are ambiguous; none falls back to vision. */
async function findTool(
  input: ToolInputs["computer_find"],
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  requirePermission(deps, "observe");
  deps.assertSessionOwner?.(input.session_id, context);
  // Audit R05: consume the NAMED current observation instead of capturing a
  // new one, which would invalidate every handle minted against it.
  const observation = await currentOrFreshObservation(deps, input.session_id);
  if (observation.metadata.observationId !== input.observation_id) {
    throw new ComputerUseError("target_stale", "Observation is not the session's current observation", "after_reobserve");
  }
  const matches = matchElements(observation, input.target_description);
  if (matches.length > 1) {
    throw new ComputerUseError("target_ambiguous", `${matches.length} controls match the description; be more specific`, "immediate");
  }
  if (matches.length === 1) {
    return {
      targetHandle: registerMatch(input, observation, matches[0], deps),
      source: "accessibility",
      groundingSource: "accessibility",
    };
  }
  if (deps.findWithVision) {
    try {
      const vision = await deps.findWithVision(
        input.session_id,
        observation.metadata.observationId,
        input.target_description
      );
      if (vision) return { targetHandle: vision.targetHandle, source: vision.source, groundingSource: vision.source };
    } catch (error) {
      if (error instanceof ComputerUseError && error.code !== "target_not_found") {
        throw error;
      }
    }
  }
  throw new ComputerUseError("target_not_found", "No control matches the description", "after_reobserve");
}

function registerMatch(
  input: ToolInputs["computer_find"],
  observation: ComputerUseObservation,
  match: ComputerUseObservation["elements"][number],
  deps: ComputerUseHostToolDeps
): string {
  const bounds = match.bounds;
  return deps.registerAccessibilityTarget(
    input.session_id,
    observation.metadata.observationId,
    { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 },
    bounds
  ).handle;
}

async function actTool(
  input: ToolInputs["computer_act"],
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  // Input is an independent permission: off means locate-only.
  requirePermission(deps, "act");
  deps.assertSessionOwner?.(input.session_id, context);
  // Audit R04: NEVER self-mint a task approval here. Consequential and
  // confirmation-required actions must carry host-side user approval.
  const outcome = await deps.dispatch(input.session_id, toActionRequest(input), "within_task");
  // Audit R04: re-check live capture permission BEFORE follow-up observation.
  const post = deps.permissions().capture
    ? await deps.observe(input.session_id).catch(() => null)
    : null;
  const record: Record<string, unknown> = {
    actionId: input.action_id,
    outcome: outcomeState(outcome.outcome),
    verification: verificationState(outcome),
    ...(post ? { postObservationId: post.metadata.observationId, postObservation: observationRecord(post) } : {}),
  };
  if (outcome.outcome === "failed" || outcome.outcome === "rejected" || outcome.outcome === "uncertain") {
    record.error = actError(outcome);
  }
  return record;
}

function actError(outcome: ComputerUseActionOutcome): ComputerUseToolError {
  const uncertain = outcome.outcome === "uncertain";
  return {
    errorCode: outcome.errorCode ?? (uncertain ? "execution_uncertain" : "verification_failed"),
    message: outcome.verification?.verified === false ? outcome.verification.reason.slice(0, 500) : "Action did not complete",
    stage: uncertain ? "completion" : "dispatch",
    retryClass: uncertain ? "none" : "retry_after_reobserve",
  };
}

async function verifyTool(
  input: ToolInputs["computer_verify"],
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  // Audit R04: verify performs observation and requires live capture permission.
  requirePermission(deps, "observe");
  deps.assertSessionOwner?.(input.session_id, context);
  // Audit R05: verify the evidence the caller named against the CURRENT
  // observation; a blank predicate is unsupported and yields "unknown".
  const observation = await currentOrFreshObservation(deps, input.session_id);
  if (input.observation_id !== undefined && observation.metadata.observationId !== input.observation_id) {
    return { verification: "unknown", reason: "observation is no longer current", observationId: observation.metadata.observationId };
  }
  const expected = input.expected_state.trim().toLowerCase();
  if (expected.length === 0) {
    return {
      verification: "unknown",
      reason: "expected_state is blank; nothing to verify",
      observationId: observation.metadata.observationId,
    };
  }
  return {
    verification: observation.structuredText.toLowerCase().includes(expected) ? "satisfied" : "unsatisfied",
    method: "structured_text_contains",
    observationId: observation.metadata.observationId,
    evidence: boundText(observation.structuredText).slice(0, 2_000),
  };
}

async function requestHandoffTool(
  input: ToolInputs["computer_request_handoff"],
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  deps.assertSessionOwner?.(input.session_id, context);
  const summary = await deps.pauseSession(input.session_id, "handoff");
  return {
    sessionId: summary.sessionId,
    state: summary.state,
    automaticInput: "revoked",
    inputRevoked: true,
  };
}

async function resumeAfterHandoffTool(
  input: ToolInputs["computer_resume_after_handoff"],
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  // Audit R04: live capture permission + session owner + explicit user handoff confirmation.
  requirePermission(deps, "observe");
  deps.assertSessionOwner?.(input.session_id, context);
  deps.assertHandoffConfirmed?.(input.session_id);
  const summary = await deps.resumeSession(input.session_id);
  // A fresh observation is mandatory before any further input.
  const observation = await deps.observe(input.session_id);
  return {
    sessionId: summary.sessionId,
    state: summary.state,
    observationId: observation.metadata.observationId,
    observation: observationRecord(observation),
  };
}

async function stopSessionTool(
  input: ToolInputs["computer_stop_session"],
  deps: ComputerUseHostToolDeps
): Promise<ComputerUseToolResult> {
  const summary = await deps.stopSession(input.session_id);
  deps.onSessionStopped?.(input.session_id);
  return {
    sessionId: summary.sessionId,
    state: summary.state,
    stopped: summary.state === "STOPPED",
  };
}

const TOOL_HANDLERS: Record<ComputerUseToolName, ToolHandler> = {
  computer_capabilities: capabilitiesTool as ToolHandler,
  computer_start_session: startSessionTool as ToolHandler,
  computer_observe: observeTool as ToolHandler,
  computer_find: findTool as ToolHandler,
  computer_act: actTool as ToolHandler,
  computer_verify: verifyTool as ToolHandler,
  computer_request_handoff: requestHandoffTool as ToolHandler,
  computer_resume_after_handoff: resumeAfterHandoffTool as ToolHandler,
  computer_stop_session: stopSessionTool as ToolHandler,
};

/**
 * Execute one public tool. Never throws for a domain failure: the result
 * carries a typed `error` record so the model can branch on the code.
 */
export async function executeComputerUseTool(
  name: ComputerUseToolName,
  params: unknown,
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  const parsed = toolInputSchemas[name].safeParse(normalizeInputKeys(params ?? {}));
  if (!parsed.success) {
    return invalidArguments(name, parsed.error.issues.map((issue) => issue.path.join(".")));
  }
  try {
    return await TOOL_HANDLERS[name](parsed.data as ToolInputs[ComputerUseToolName], deps, context);
  } catch (error) {
    if (error instanceof ComputerUseError) {
      return failed(error, stageOf(name));
    }
    return failed(new ComputerUseError("backend_unavailable", "Computer Use backend failure"), "readiness");
  }
}

function invalidArguments(name: ComputerUseToolName, paths: readonly string[]): ComputerUseToolResult {
  return {
    error: {
      errorCode: "action_not_authorized",
      message: `Invalid arguments for ${name}: ${paths.join(", ")}`,
      stage: "dispatch",
      retryClass: "none",
    },
  };
}

/* ------------------------------ registry ------------------------------ */

let registry: ComputerUseHostToolDeps | null = null;

/** Install the production supervisor surface (composition root). */
export function setComputerUseHostToolDeps(deps: ComputerUseHostToolDeps | null): void {
  registry = deps;
}

export function hasComputerUseHostToolDeps(): boolean {
  return registry !== null;
}

/** Whether the nine tools may be advertised at all on this platform/build. */
export function isComputerUseToolingAvailable(): boolean {
  return process.platform === "win32" && registry !== null;
}

export interface ComputerUseChatToolExecution {
  readonly success: boolean;
  readonly result: ComputerUseToolResult;
  /** T05: transient target-only image artifacts — NEVER copied into `result`. */
  readonly modelArtifacts?: readonly ImageModelArtifact[];
}

/**
 * T05: execute a Computer Use public tool and separate safe metadata-only tool
 * JSON (`result`) from optional transient visual-planner images (`modelArtifacts`).
 * Screenshots NEVER appear inside `result`.
 */
export async function executeComputerUseToolForChat(
  name: ComputerUseToolName,
  params: unknown,
  deps: ComputerUseHostToolDeps,
  context?: ComputerUseToolContext
): Promise<ComputerUseChatToolExecution> {
  const capturedArtifacts: ImageModelArtifact[] = [];
  const wrappedDeps: ComputerUseHostToolDeps = {
    ...deps,
    observe: async (sessionId) => {
      const obs = await deps.observe(sessionId);
      const artifacts = deps.buildVisualArtifacts?.(sessionId, obs) ?? [];
      capturedArtifacts.splice(0, capturedArtifacts.length, ...artifacts);
      // Record the exact attachment truth on metadata while stripping image bytes from JSON.
      const { transientTargetImage: _strip, ...safeObs } = obs;
      return {
        ...safeObs,
        metadata: {
          ...safeObs.metadata,
          plannerImageAttached: artifacts.length > 0,
        },
      };
    },
  };
  const result = await executeComputerUseTool(name, params, wrappedDeps, context);
  const failedResult = typeof result.error === "object" && result.error !== null;
  if (!failedResult && (name === "computer_observe" || name === "computer_resume_after_handoff")) {
    result.plannerImageAttached = capturedArtifacts.length > 0;
  }
  return {
    success: !failedResult,
    result,
    ...(!failedResult && capturedArtifacts.length > 0 ? { modelArtifacts: capturedArtifacts } : {}),
  };
}

/** Executor entry returning sibling transient visual-planner artifacts when approved. */
export async function executeComputerUseToolWithArtifactsFromRegistry(
  name: string,
  params: unknown,
  context?: ComputerUseToolContext
): Promise<ComputerUseChatToolExecution> {
  if (!isComputerUseToolName(name)) {
    return {
      success: false,
      result: { error: { errorCode: "protocol_mismatch", message: `Unknown Computer Use tool ${name}`, stage: "dispatch", retryClass: "none" } },
    };
  }
  if (!registry) {
    return {
      success: false,
      result: {
        error: {
          errorCode: "backend_unavailable",
          message: "Computer Use is not available in this build",
          stage: "startup",
          retryClass: "none",
        },
      },
    };
  }
  return executeComputerUseToolForChat(name, params, registry, context);
}

/** Executor entry: route one tool through the installed surface with caller context. */
export async function executeComputerUseToolFromRegistry(
  name: string,
  params: unknown,
  context?: ComputerUseToolContext
): Promise<ComputerUseToolResult> {
  if (!isComputerUseToolName(name)) {
    return { error: { errorCode: "protocol_mismatch", message: `Unknown Computer Use tool ${name}`, stage: "dispatch", retryClass: "none" } };
  }
  if (!registry) {
    return {
      error: {
        errorCode: "backend_unavailable",
        message: "Computer Use is not available in this build",
        stage: "startup",
        retryClass: "none",
      },
    };
  }
  return executeComputerUseTool(name, params, registry, context);
}
