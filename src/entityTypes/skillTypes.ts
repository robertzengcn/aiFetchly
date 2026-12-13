/**
 * Type definitions for the AI Skills System.
 *
 * Skills are named, versioned capabilities that the AI can invoke
 * during conversations. They are composed of a manifest (metadata)
 * and executable logic.
 */

import type { ToolFunction } from "@/api/aiChatApi";
import type { ToolTimeoutClass } from "@/service/ToolTimeoutPolicy";
import type {
  ModelArtifact,
  PermissionPreview,
} from "@/entityTypes/aiImageAttachmentToolTypes";
import type { HostAuthorizedRecoveryV1 } from "@/entityTypes/pluginExecutionTypes";
import type { TaintPermissionPreview } from "@/entityTypes/untrustedContentTypes";

/**
 * Result returned by a skill's execute function.
 * The SkillExecutor wraps this into a full ToolExecutionResult.
 */
export interface SkillExecutionResult {
  readonly success: boolean;
  readonly result: Record<string, unknown>;
  /**
   * Transient model artifacts (e.g. prepared images) destined for the next AI
   * request round. This is a SIBLING of `result`, never a child, so that the
   * metadata-only serializers (normalizeToolResult, hooks, persistence, renderer
   * events) — which spread only `result` — naturally exclude it.
   *
   * The query loop reads this off the wrapped ToolExecutionResult and appends a
   * model-only handoff message. It MUST NOT be persisted, logged, emitted to the
   * renderer, or passed to hooks.
   */
  readonly modelArtifacts?: readonly ModelArtifact[];
  /**
   * Transient prompt-skill instruction block (natural-language-skill-
   * installation design §10.5). A SIBLING of `result` with the same
   * non-persistence contract as modelArtifacts: the query loop reads it to
   * append a model-only handoff message; serializers that spread only
   * `result` never see it.
   */
  readonly promptSkillContext?: import("./promptSkillTypes").PromptSkillContextAttachment;
}

// ---------------------------------------------------------------------------
// Tier — Where a skill executes
// ---------------------------------------------------------------------------

/** Execution tier determines the runtime environment for a skill. */
export type SkillTier =
  | "renderer" // Pure computation in renderer process (no side effects)
  | "main" // Main process via IPC (filesystem, OS, Puppeteer)
  | "sandboxed"; // Isolated VM for untrusted code (isolated-vm)

// ---------------------------------------------------------------------------
// Permission categories — Risk-based classification
// ---------------------------------------------------------------------------

/**
 * Permission category determines the user-consent policy for a skill.
 *
 * - `pure`        — No side effects. Auto-allowed, never prompts the user.
 * - `network`     — External HTTP calls. Prompts once per domain.
 * - `filesystem`  — Local file read/write. Always prompts.
 * - `automation`  — Puppeteer, social posting, scraping. Always prompts.
 * - `shell`       — Local shell command execution. Always prompts, shows command preview.
 */
export type SkillPermissionCategory =
  | "pure"
  | "network"
  | "filesystem"
  | "automation"
  | "shell";

// ---------------------------------------------------------------------------
// Skill source — Origin of the skill
// ---------------------------------------------------------------------------

/** Where the skill comes from. */
export type SkillSource =
  | "built-in" // Shipped with the app, fully trusted
  | "user" // Personal script written by a power user
  | "marketplace"; // Imported from an external source

// ---------------------------------------------------------------------------
// SkillDefinition — Full runtime representation of a registered skill
// ---------------------------------------------------------------------------

/**
 * Complete definition of a skill in the registry.
 *
 * Each entry maps 1:1 to a `ToolFunction` (the LLM-facing subset:
 * name, description, parameters) plus execution metadata.
 */
export interface SkillDefinition {
  /** Unique kebab-case identifier (e.g., `google_search`). */
  readonly name: string;

  /** Human-readable description shown to the LLM. */
  readonly description: string;

  /** JSON Schema for input validation. */
  readonly parameters: Record<string, unknown>;

  /** Where the skill executes. */
  readonly tier: SkillTier;

  /** Whether user consent is needed before execution. */
  readonly requiresConfirmation: boolean;

  /** Risk-based permission classification. */
  readonly permissionCategory: SkillPermissionCategory;

  /** The function that runs the skill. */
  readonly execute: (
    args: Record<string, unknown>,
    context: SkillExecutionContext
  ) => Promise<SkillExecutionResult>;

  /** Origin of the skill. */
  readonly source: SkillSource;

  /**
   * Timeout class for this tool. If absent, the runtime infers a default
   * from the tool name via inferTimeoutClassByName.
   */
  readonly timeoutClass?: ToolTimeoutClass;

  /**
   * Dynamic timeout-class resolver. When present, overrides timeoutClass
   * based on the actual call arguments. Used to route heavy argument
   * combinations to the async path.
   */
  readonly resolveTimeoutClass?: (
    args: Record<string, unknown>
  ) => ToolTimeoutClass;

  /**
   * When true, the runtime may request whatever partial data the tool has
   * collected when the timeout fires. The tool's execute() must return
   * promptly when its cancellation signal is set.
   */
  readonly supportsPartialResult?: boolean;

  /**
   * When true (or when resolveAsync returns true for the specific call),
   * the tool runs asynchronously via the ToolJobRegistry instead of
   * blocking a foreground timeout. This is MANAGED async: the host
   * registers the job, emits progress, waits locally by polling the
   * registry, and returns the REAL final tool result to the model — the
   * model does not poll and never sees a `{ async: true, job_id }`
   * placeholder for these calls.
   */
  readonly async?: boolean;

  /**
   * Argument-driven async dispatch resolver. When this returns true (or
   * when the static `async` flag is true), the runtime dispatches the
   * call through the async job path. Use this to route heavy argument
   * combinations (e.g. `max_results > 20`) to the async path while
   * keeping light calls synchronous.
   */
  readonly resolveAsync?: (args: Record<string, unknown>) => boolean;

  /**
   * True when the imported skill is derived from SKILL.md guidance only and
   * does not provide a real executable entrypoint for side-effect operations.
   */
  readonly documentationOnly?: boolean;

  /**
   * File extensions this skill can handle (e.g. [".xlsx", ".csv"]).
   * When an uploaded attachment matches, the AI model is directed to call
   * this skill instead of the generic `read_attachment_content` tool.
   */
  readonly supportedFileTypes?: readonly string[];

  /**
   * Plugin owner name. When set, the skill is only effective if the owning
   * plugin is enabled (plugin.enabled && skill.enabled). (Design §8.3)
   */
  readonly pluginOwner?: string;

  /**
   * Optional metadata-only permission preview builder. When a tool requires
   * confirmation, SkillExecutor calls this with the (already-sanitized)
   * resolved args and attaches the returned preview to the deferred
   * permission-result so the UI can describe the call beyond the generic
   * category prompt (e.g. listing the files that will be transferred).
   *
   * The returned `items` are UNVALIDATED requested values for display only.
   * They are never treated as proof of safety — the skill re-validates paths
   * after approval.
   */
  readonly buildPermissionPreview?: (
    args: Record<string, unknown>
  ) => PermissionPreview | undefined;

  /**
   * Optional tool-confirmation classification. `request_scoped_action` tools
   * (e.g. outbound email send) can never be auto-approved purely by the
   * conversation's approval mode; they require an explicit request-scoped
   * authorization derived from trusted current-turn state (technical design
   * §14.1). Defaults to `standard_permission`.
   */
  readonly confirmationPolicy?: ToolConfirmationPolicy;
}

/**
 * How a tool's confirmation is decided relative to the generic chat approval
 * modes (technical design §14.1). `request_scoped_action` marks tools whose
 * side effects must be authorized by the current user request, not by
 * `approve_for_me` / `full_access` alone.
 */
export type ToolConfirmationPolicy =
  | "standard_permission"
  | "request_scoped_action";

// ---------------------------------------------------------------------------
// SkillExecutionContext — Context passed to the executor
// ---------------------------------------------------------------------------

/** Runtime context for a single skill execution. */
export interface SkillExecutionContext {
  /** The conversation where this execution originated. */
  readonly conversationId: string;

  /** The skill being invoked. */
  readonly skillName?: string;

  /** Server-assigned tool call ID for correlating request/response. */
  readonly toolCallId: string;

  /**
   * C-FR-09: the ToolJobRegistry job id when this execution runs as a
   * managed-async job. Tools that block waiting for the user (credential
   * cards, handoffs) mark the job waiting_for_user so the parent's poll
   * deadline excludes the wait.
   */
  readonly jobId?: string;

  /** Arguments from the LLM's tool_call event. */
  readonly args?: Record<string, unknown>;

  /** Chat model selected for the parent turn that invoked this skill. */
  readonly model?: string;

  /**
   * FR-24 budget input: the caller's estimate of tokens still available in
   * the active context window. Prompt-skill invocation uses it to bound the
   * hidden instruction block against the REAL remaining budget instead of a
   * fixed default. Optional — older callers omit it and the invocation
   * falls back to its documented defaults.
   */
  readonly remainingContextTokens?: number;

  /**
   * When true, the caller has already obtained user consent (e.g. via
   * resume-after-permission-grant). SkillExecutor should skip the
   * permission check and proceed directly to execution.
   */
  readonly skipPermissionCheck?: boolean;

  /**
   * §10.3: set by the untrusted-action gate when conversation taint requires
   * a fresh one-shot confirmation. Bypasses stored and session grants so
   * SkillExecutor always synthesizes `needsPermissionPrompt: true`.
   */
  readonly forceOneShotPrompt?: boolean;

  /** §10.3 approval-card payload for taint-escalated confirmations (UCS-14). */
  readonly taintProvenancePreview?: TaintPermissionPreview;

  /**
   * R03: set ONLY by the scheduled executor for unattended runs. Trusted
   * host state — never a tool argument. Mutation tools consult it as the
   * service-level second guard.
   */
  readonly scheduledOrigin?: boolean;

  /**
   * Emits a progress event for this tool call. Optional — fast tools leave it
   * undefined. Wired by the caller (e.g. AIChatQueryLoop) to a sink that
   * emits AIChatQueryToolProgressEvent.
   */
  readonly emitProgress?: (event: {
    phase: "queued" | "running" | "fetching" | "extracting" | "finalizing";
    message: string;
    progress?: number | null;
    partialCount?: number | null;
    expectedCount?: number | null;
  }) => void;

  /**
   * Optional abort signal. Set by AIChatQueryLoop when the tool call is
   * raced against a timeout. Skills MAY ignore it but SHOULD check
   * signal.aborted between long steps to fail fast.
   */
  readonly signal?: AbortSignal;

  /**
   * Authoritative wall-clock deadline for managed-async tool execution
   * (HOST-07). Derived from the clamped plugin tool policy maxRunMs (or the
   * host ceiling) and threaded through SkillExecutor → ToolExecutor →
   * MCPToolService so every inner timeout derives from the remaining budget.
   * Foreground callers omit it.
   */
  readonly deadlineEpochMs?: number;

  /**
   * H5: the same deadline on a MONOTONIC clock (performance.now() anchor).
   * Present whenever `deadlineEpochMs` is set; the MCP execution path derives
   * every inner timeout from this anchor so wall-clock changes can never
   * extend or truncate the job. Absent for foreground callers.
   */
  readonly deadlinePerfMs?: number;

  /**
   * Trusted per-job execution id (host registry-generated, never tool args).
   * One id binds the host context file, the artifact staging directory, the
   * journal, and post-exit promotion (TODO 2026-10-17 §2 H1). Omitted by
   * callers with no artifact promotion path.
   */
  readonly executionId?: string;

  /**
   * The recovery attempt the host recovery ledger authorized for this call
   * (H1/H3). Supplied by the main process from the ledger reservation, never
   * from model tool arguments; the plugin validates it against its own
   * bookkeeping and refuses recovery when it is absent.
   */
  readonly authorizedRecovery?: HostAuthorizedRecoveryV1;

  /**
   * Number of `image_url` content parts already present in the outgoing
   * request transcript, computed by AIChatQueryLoop immediately before tool
   * execution. Image-attaching tools use this to enforce the combined
   * per-request image cap (<= 3) across user-selected AND tool-selected
   * images. Undefined when the caller does not supply it (tools should
   * treat undefined as 0).
   */
  readonly currentRequestImageCount?: number;

  /**
   * Total character length of all `image_url.url` data URLs already present
   * in the outgoing request transcript, computed by AIChatQueryLoop. Lets
   * image-attaching tools enforce the cumulative client data-URL budget
   * (<= 6,000,000 chars). Undefined when the caller does not supply it.
   */
  readonly currentRequestImageDataUrlChars?: number;

  /**
   * Trusted current-turn user message id (main process supplied, never tool
   * args). Threads into intent-aware delivery tools so authorization is bound
   * to the exact user message that requested the action.
   */
  readonly sourceUserMessageId?: string;

  /**
   * Trusted identity of the agent that owns this execution (main process
   * supplied, never tool args).
   *
   * Used by preserved-output retrieval to scope the per-turn allowance per
   * agent, so a sub-agent cannot spend the parent's budget and cannot be
   * silently merged into it.
   */
  readonly ownerAgentId?: string;

  /**
   * B11/M-FR-07: trusted ROOT (parent) conversation id for sub-agent
   * executions, supplied by the engine — never tool arguments. Browser
   * sessions started by a sub-agent record it so the parent chat can
   * drive/take over that session.
   */
  readonly rootConversationId?: string;

  /**
   * Persisted outbound-email intent decision id for this turn. Null when no
   * outbound-email intent was resolved. Supplied by the main process.
   */
  readonly intentDecisionId?: number | null;

  /**
   * Trusted outbound-email authorization triple for a direct send, resolved by
   * the tool gate (§14.2) from the turn's intent + draft batch — NEVER from
   * tool arguments (AD-003). Present only when the gate has authorized a
   * `start_email_send_task` call; the send tool uses it to claim the batch
   * via `OutboundEmailDeliveryService.claim` (§15.1 idempotency key) instead of
   * the legacy `startBulkEmailSendTask` path. Null/undefined for non-send
   * tools and for blocked send calls.
   */
  readonly outboundAuthorization?: {
    readonly batchId: number;
    readonly authorizationId: number;
    readonly batchHash: string;
  } | null;
}

// ---------------------------------------------------------------------------
// ModuleExecutionContext — Subset of SkillExecutionContext that modules
// (GoogleMapsModule, YandexMapsModule, etc.) consume to emit progress.
// ---------------------------------------------------------------------------

/**
 * Progress event shape emitted by browser-tool modules.
 *
 * `phase` uses the same vocabulary as SkillExecutionContext.emitProgress so
 * the event can be forwarded verbatim to the UI.
 */
export interface ToolProgressEvent {
  phase: "queued" | "running" | "fetching" | "extracting" | "finalizing";
  message: string;
  progress?: number | null;
  partialCount?: number | null;
  expectedCount?: number | null;
}

/**
 * Context object passed by ToolExecutor to the long-running browser-tool
 * modules so they can emit progress and register partial snapshots.
 */
export interface ModuleExecutionContext {
  /** Server-assigned tool call ID for correlating request/response. */
  readonly toolCallId: string;
  /**
   * When true, the caller already obtained user consent for this exact tool
   * call. Nested ToolExecutor calls must not prompt again.
   */
  readonly skipPermissionCheck?: boolean;
  /**
   * Emits a progress event for this tool call. Optional — when absent the
   * module should silently skip (no crash, no behavior change).
   */
  readonly emitProgress?: (event: ToolProgressEvent) => void;
  /**
   * Optional abort signal. Long-running modules SHOULD register a listener
   * and stop work promptly when aborted. Short modules MAY ignore it.
   */
  readonly signal?: AbortSignal;
  /**
   * Authoritative wall-clock deadline for managed-async execution (HOST-07).
   * Set from the plugin tool policy's clamped maxRunMs; when present, the
   * MCP execution path derives every inner timeout from the remaining budget
   * instead of applying the foreground 240 s race. Optional — foreground
   * callers omit it and keep the existing behavior.
   */
  readonly deadlineEpochMs?: number;
  /** H5: monotonic-clock anchor for the same deadline (performance.now). */
  readonly deadlinePerfMs?: number;
  /** Trusted per-job execution id shared by context, staging, and promotion (H1). */
  readonly executionId?: string;
  /**
   * Chat model selected for the parent turn (U12): forwarded to the
   * quarantined reader as its normal-model fallback route identity.
   */
  readonly model?: string;
  /** Recovery attempt the host ledger authorized for this call (H1/H3). */
  readonly authorizedRecovery?: HostAuthorizedRecoveryV1;
}

// ---------------------------------------------------------------------------
// SkillManifest — JSON structure within a skill package zip
// ---------------------------------------------------------------------------

/** Non-pip system dependency declared by a Python skill (e.g. Poppler). */
export interface SkillPythonSystemDep {
  readonly name: string;
  readonly probe: string;
  readonly install_hint?: {
    readonly darwin?: string;
    readonly linux?: string;
    readonly win32?: string;
  };
}

/** Python runtime block in manifest.json when `runtime` is `"python"`. */
export interface SkillPythonManifestBlock {
  /** Interpreter constraint (e.g. `">=3.10"`). Only `>=M.m` is strictly enforced. */
  readonly version: string;
  /** Relative path to a hash-pinned requirements file inside the skill zip. */
  readonly requirements_file: string;
  /** Optional binaries that must exist on PATH (probed via `probe --version`). */
  readonly system?: readonly SkillPythonSystemDep[];
}

/**
 * Optional Python sidecar for `runtime: "javascript"` documentation skills.
 * When present and the tool is invoked with `attachment_ref`, aiFetchly may
 * run the listed `.py` entry with a per-skill venv (same rules as `python` block)
 * instead of only returning SKILL.md + converted attachment markdown.
 */
export interface SkillPythonAttachmentExecutionBlock {
  readonly version: string;
  readonly requirements_file: string;
  /** Relative path to the `.py` script (not the JS documentation entry). */
  readonly entry: string;
  readonly system?: readonly SkillPythonSystemDep[];
}

/** Supported skill package runtimes. */
export type SkillManifestRuntime = "javascript" | "python";

/**
 * Manifest for importable skill packages.
 * Stored in `manifest.json` at the root of the zip.
 */
export interface SkillManifest {
  /** Unique kebab-case identifier. */
  readonly name: string;

  /** Semver version string (e.g., `1.0.0`). */
  readonly version: string;

  /** Human-readable description (max 500 characters). */
  readonly description: string;

  /** Skill author (optional). */
  readonly author?: string;

  /** Runtime type — `javascript` (sandboxed VM) or `python` (per-skill venv). */
  readonly runtime: SkillManifestRuntime;

  /** Relative path within the zip to the entry file (.js or .py). */
  readonly entry: string;

  /** JSON Schema for inputs. */
  readonly parameters: Record<string, unknown>;

  /** Declared permission requirements. */
  readonly permissions?: SkillPermissionCategory[];

  /**
   * File extensions this skill can handle (e.g. [".xlsx", ".csv"]).
   * Used to route uploaded attachments to the right skill automatically.
   */
  readonly supportedFileTypes?: readonly string[];

  /**
   * When true, skill is documentation-only (SKILL.md wrapper); no JS/Python
   * execution for side effects.
   */
  readonly documentationOnly?: boolean;

  /** Required when `runtime` is `"python"`; ignored for JavaScript skills. */
  readonly python?: SkillPythonManifestBlock;

  /**
   * Optional Python execution for documentation-only JavaScript skills when
   * `attachment_ref` is set. Requires hash-pinned `requirements_file` and a
   * `.py` entry inside the skill zip; venv is prepared on import like Python skills.
   */
  readonly python_attachment_execution?: SkillPythonAttachmentExecutionBlock;
}

// ---------------------------------------------------------------------------
// Helper: convert SkillDefinition → ToolFunction
// ---------------------------------------------------------------------------

/**
 * Extracts the LLM-facing subset of a `SkillDefinition`.
 *
 * This is the shape that gets sent to the AI server as `client_tools`.
 */
export function skillDefinitionToToolFunction(
  skill: SkillDefinition
): ToolFunction {
  const description = skill.documentationOnly
    ? `[documentation-only skill] ${skill.description} NOTE: This skill does not execute external scripts or mutate files in aiFetchly.`
    : skill.description;

  return {
    type: "function",
    name: skill.name,
    description,
    parameters: skill.parameters,
  };
}
