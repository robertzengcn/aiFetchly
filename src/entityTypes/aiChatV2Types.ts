import { MessageType } from "@/entityTypes/commonType";
import type {
  AIChatPlanStateView,
  AIChatPlanQuestionView,
  AIChatPlanVersionView,
  ChatV2Mode,
  AIChatPlanStatus,
} from "@/entityTypes/aiChatPlanTypes";
import type { ChatV2AtMentionMetadata } from "@/entityTypes/aiChatAtMentionTypes";
import type { ChatV2PastedBlockMetadata } from "@/entityTypes/pastedTextTypes";
import type {
  ChatV2GoalStateEvent,
  ChatV2GoalIterationEvent,
  ChatV2GoalEvidenceEvent,
  ChatV2GoalVerificationEvent,
} from "@/entityTypes/aiChatGoalTypes";
import type { ChatV2TaskExecutionStateEvent } from "@/entityTypes/aiTaskExecutionTypes";
import type { AIArtifactToolMetadata } from "@/entityTypes/aiArtifactTypes";
import type {
  AIChatRecoveryLayer,
  AIChatRecoveryReason,
  ChatV2RecoveryMetadata,
} from "@/service/AIChatRecoveryTypes";
import type { OpenAIChatImage } from "@/api/aiChatApi";

export type {
  ChatV2Mode,
  AIChatPlanStatus,
} from "@/entityTypes/aiChatPlanTypes";

/**
 * Tool approval mode for AI Chat V2 conversations.
 * Controls how permission-required tools are handled during a chat turn.
 *
 * - `ask_for_approval`: Show permission prompts for non-pure tools (default).
 * - `approve_for_me`  : Auto-approve non-shell tools; shell still prompts.
 * - `full_access`     : Auto-approve all registered tools after hard safety checks;
 *                        dependency installs still prompt.
 */
export type ChatToolApprovalMode =
  | "ask_for_approval"
  | "approve_for_me"
  | "full_access";

/** Persisted reasoning metadata for an assistant message. Local user data. */
export interface ChatV2ReasoningMetadata {
  content: string;
  format: "plain_text";
  source: "server" | "local_provider" | "unknown";
  model?: string;
  truncated?: boolean;
}

export type ChatV2GeneratedImage = OpenAIChatImage;

/** Identifies one AI-generated image inside an assistant message. */
export interface ChatV2GeneratedImageReference {
  readonly messageId: string;
  readonly imageIndex: number;
}

/** Persisted metadata for a referenced AI-generated image. */
export interface ChatV2GeneratedImageReferenceMetadata {
  readonly messageId: string;
  readonly imageIndex: number;
  readonly fileName?: string;
  readonly protocolUrl?: string;
}

/** Authoritative main-process lifecycle state for a conversation turn. */
export type ChatV2RuntimeStatus =
  | "idle"
  | "running"
  | "awaiting_permission"
  | "awaiting_user";

// ---------------------------------------------------------------------------
// Attachment types
// ---------------------------------------------------------------------------

export type ChatV2AttachmentKind = "document" | "image";

export interface ChatV2UploadedAttachment {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  contentBase64: string;
  kind: ChatV2AttachmentKind;
}

export interface ChatV2AttachmentMetadata {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  kind: ChatV2AttachmentKind;
  processingMode?: "staged_markdown" | "rag_ingestion" | "image_url";
  documentId?: number;
  /**
   * Inline `data:` URL for an image attachment preview. Only present for
   * `kind === "image"`. Carries the same downscaled base64 bytes sent to the
   * model, so the user's own message bubble can render the image they sent
   * without a separate fetch. Persisted on the user row so previews survive
   * history reloads.
   */
  previewDataUrl?: string;
}

/** Scheduled-loop metadata attached to user/assistant rows produced by a
 * scheduled occurrence (technical-design §9.5). Bounded and renderer-safe. */
export interface ChatV2ScheduledLoopMetadata {
  readonly scheduleId: number;
  readonly taskId: number;
  readonly runId: number;
  readonly occurrence: number;
  readonly scheduledFor?: string;
  readonly catchUp: boolean;
  readonly status?: "running" | "completed" | "failed" | "cancelled";
}

/**
 * Persisted provenance for one archived passage the user selected before
 * sending a turn (technical-design §13.3). References only, never text.
 */
export interface ChatV2HistorySelectionMetadata {
  /** Opaque epoch-scoped archive reference (no readable offsets exposed). */
  readonly sourceId: string;
  /** Archive message id the excerpt belongs to. */
  readonly messageId: string;
  /** Archive row role at resolution time. */
  readonly role: string;
  /** ISO timestamp of the archived message. */
  readonly timestamp: string;
  /** Whether the backend returned the requested interval verbatim. */
  readonly exact: boolean;
}

/** Metadata stored on v2 chat rows in the existing ai_chat_messages table. */
export interface ChatV2MessageMetadata {
  source: "chat-v2" | "slash-command" | "scheduled-loop";
  /**
   * Chat-titles design §7.2 (B01): the RAW visible typed text exactly as the
   * user entered it, before attachment enrichment, mention expansion, or
   * injected context. Bounded to 2,000 characters. Titles and navigation
   * excerpts read ONLY this — persisted `content` may mix in non-typed
   * context that must never reach a title request or the sidebar.
   */
  safeTypedText?: string;
  /**
   * r3 G01: the provider config version that EXECUTED this exchange. Title
   * selection uses it to refuse sending one provider's excerpt under a
   * different provider's job. Absent on legacy rows (treated as compatible).
   */
  sourceProviderVersion?: number;
  openaiResponseId?: string;
  finishReason?: string | null;
  cancelled?: boolean;
  error?: string;
  /**
   * Turn association (technical-design §4.3). Generated by the engine when it
   * accepts a user request and propagated to every assistant/tool save in the
   * turn so the archive can group rows by turn. Absent on legacy rows (backfill
   * groups by ordered user-message boundaries).
   */
  turnId?: string;
  toolCallId?: string;
  toolName?: string;
  toolArguments?: Record<string, unknown>;
  toolResult?: Record<string, unknown>;
  toolResultStatus?: "success" | "error";
  /**
   * B10 (FR-13/14/21/22, AC-25/27): successor-turn disclosure. Marks an
   * assistant message rendered from a Continue/Retry successor turn (with
   * the successor execution id) so the UI — and any future caption — can
   * distinguish the new attempt from the superseded parent turn. Set by the
   * renderer at successor attach; never sent to the model.
   */
  successorMode?: "continue" | "retry";
  successorExecutionId?: string;
  /**
   * Bounded preserved-output references for a large tool result
   * (recoverable large tool results). These descriptors contain NO bulk
   * payload - only identity, sizes, and preservation state - so message
   * metadata stays small no matter how large the tool output was.
   */
  toolOutputRefs?: Array<{
    outputId: string;
    capturedBytes: number;
    preservation: "complete" | "partial";
    sourceCompleteness: "complete" | "partial" | "unknown";
  }>;
  /** "complete" | "partial" | "unavailable" - what WE preserved. */
  toolOutputPreservation?: "complete" | "partial" | "unavailable";
  /** Bounded preview, explicitly labelled as a preview in the UI. */
  toolOutputPreview?: string;
  toolResultSummary?: string;
  /**
   * Stage A §3.3 (generator-streaming PRD FR-006): set by the renderer
   * presenter when a REQUIRED tool persistence write failed — the tool card
   * shows "not run: could not be saved" (call failed) or "result not saved"
   * (the tool ran but its result could not be stored). The tool is never
   * re-run. Presentation-only.
   */
  toolPersistFailure?:
    | "tool_call_persist_failed"
    | "tool_result_persist_failed";
  /**
   * Presentation-only marker set by the renderer presenter when a permission
   * prompt was approved and the real tool result replaced it (design §15.5):
   * keeps the owning execution group expanded so the just-approved output is
   * visible instead of auto-collapsing on completion.
   */
  permissionResumed?: boolean;
  success?: boolean;
  executionTimeMs?: number;
  summary?: string;
  /** Persisted reasoning metadata for an assistant message. Local user data. */
  reasoning?: ChatV2ReasoningMetadata;
  attachments?: ChatV2AttachmentMetadata[];
  generatedImages?: ChatV2GeneratedImage[];
  /** Generated images referenced as edit inputs for this turn. */
  readonly generatedImageReferences?: readonly ChatV2GeneratedImageReferenceMetadata[];
  // Plan-mode fields (present only on plan-related display rows)
  planEventType?:
    | "ask_user_question"
    | "plan_submitted"
    | "plan_approved"
    | "plan_rejected"
    | "plan_blocked_tool"
    | "plan_changes_requested";
  planId?: string;
  planVersion?: number;
  questionId?: string;
  questionView?: AIChatPlanQuestionView;
  planStateView?: AIChatPlanStateView;
  planBlockedToolName?: string;
  planBlockedReason?: string;
  // tool_progress: live progress metadata for long-running tools
  toolProgress?: {
    phase?: "queued" | "running" | "fetching" | "extracting" | "finalizing";
    message?: string;
    progress?: number | null;
    partialCount?: number | null;
    expectedCount?: number | null;
    updatedAt: number;
  };
  // @-mention context resolved at send time for user messages.
  atMentions?: readonly ChatV2AtMentionMetadata[];
  /**
   * Pasted-text placeholders resolved at send time.
   * Visible in UI, excluded from compact/memory/model context unless the
   * resolution service expands it.
   */
  pastedBlocks?: readonly ChatV2PastedBlockMetadata[];
  // AI artifact pointer (metadata only — never the full HTML content).
  // Present on tool_result messages produced by create_html_artifact.
  artifact?: AIArtifactToolMetadata;
  /**
   * Host-registered plugin result artifacts (design §13.4). Opaque `pa_…`
   * store ids only — never filesystem paths. Attached to the bounded tool
   * payload by the host after promotion; the renderer previews, exports, and
   * deletes them through the plugin-artifact IPC, which re-verifies
   * conversation ownership in the main process.
   */
  pluginArtifacts?: ChatV2PluginArtifactMetadata[];
  // Slash-command result rows. Present only on assistant messages rendered
  // from a slash-command dispatch's show_result variant.
  slashCommandResult?: boolean;
  slashCommandName?: string;
  /** Recovery metadata persisted on the assistant row when any recovery
   * layer activated during the turn. Technical-design §15.1. */
  recovery?: ChatV2RecoveryMetadata;
  /** Scheduled-loop metadata for rows produced by a scheduled occurrence. */
  scheduledLoop?: ChatV2ScheduledLoopMetadata;
  /**
   * User-selected archived passages for the NEXT reply, persisted with the
   * user-turn row that submitted them (technical-design §13.3).
   *
   * References/provenance only — the original passage text is NEVER stored
   * here. `sourceId` is the opaque, epoch-scoped reference the engine
   * re-resolved on submit; `exact` records whether the archive returned the
   * requested interval verbatim.
   */
  historySelections?: readonly ChatV2HistorySelectionMetadata[];
  /** Visible in history but excluded from model, compact, and memory context.
   * Used for the raw `/loop` command and its local confirmation row so the
   * model does not interpret schedule-management text as a new instruction. */
  localOnly?: boolean;
  /** Present on user rows delivered as steering into an active turn. */
  steering?: ChatV2SteeringMetadata;
  /** Present on the final assistant row when steering changed direction
   * mid-turn; offsets split the visible content for marker rendering. */
  directionTransitions?: readonly ChatV2DirectionTransition[];
}

/**
 * One host-registered plugin result artifact (design §13.4): an opaque,
 * epoch-scoped store id plus presentation-only descriptors. Never a path.
 */
export interface ChatV2PluginArtifactMetadata {
  id: string;
  format: "json" | "csv";
  recordCount: number;
  sizeBytes?: number;
  createdAt?: string;
  expiresAt?: string;
}

/** Renderer request to start a streaming chat turn. */
export interface ChatV2StreamRequest {
  conversationId?: string;
  message: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  systemPrompt?: string;
  mode?: ChatV2Mode;
  /** UI preference: render the reasoning panel when reasoning data exists. */
  showReasoning?: boolean;
  /** Provider/server reasoning request option; derived from showReasoning when omitted. */
  reasoning?: {
    enabled: boolean;
    effort?: "low" | "medium" | "high";
    summary?: "auto" | "concise" | "detailed";
  };
  toolApprovalMode?: ChatToolApprovalMode;
  uploadedFiles?: ChatV2UploadedAttachment[];
  /**
   * Send-time only: pasteId -> full cleaned paste body. Expanded into the
   * model-facing message right before mention resolution.
   */
  pastedContents?: Record<string, string>;
  /** Send-time only: generated images the user selected as edit inputs. */
  readonly generatedImageReferences?: ChatV2GeneratedImageReference[];
  /**
   * Send-time only: the reference set the user explicitly confirmed in the
   * batch dialog. The main process normalizes and stages it in trusted
   * main-process state before the model can influence batch execution; the
   * field is stripped from the request before it reaches the engine, so the
   * model never sees or overrides the confirmed set.
   */
  confirmedGeneratedImageBatch?: {
    readonly references: ChatV2GeneratedImageReference[];
  };
  /**
   * Send-time only: opaque archive references the user selected before
   * sending (§13.3). Opaque refs only — the renderer never supplies passage
   * text. The backend re-resolves each reference against the current epoch and
   * revision, rejects any that cannot fit, and persists accepted references
   * with the user-turn metadata.
   */
  historySelectionIds?: readonly string[];
  /**
   * Stable submission id for transport retry (§13.3). A retry carrying the
   * same submission id reuses the accepted user message instead of adding a
   * second selected-context row.
   */
  submissionId?: string;
}

export interface ChatV2HistoryRequest {
  conversationId: string;
  limit?: number;
  offset?: number;
}

export interface ChatV2ClearConversationRequest {
  conversationId: string;
}

export type WorkspaceTrustScope = "instructions" | "all";

export interface WorkspaceWatchAcquireRequest {
  readonly conversationId: string;
  readonly workspaceId?: string;
}

export interface WorkspaceWatchReleaseRequest {
  readonly conversationId: string;
  readonly workspaceId?: string;
}

export interface WorkspaceTrustSetRequest {
  readonly workspaceId: string;
  readonly scope: WorkspaceTrustScope;
}

export interface WorkspaceWatchAcquireResponse {
  readonly workspaceId: string;
}

export interface WorkspaceTrustPreviewResponse {
  readonly content: string;
}

export interface WorkspaceTrustSetResponse {
  readonly ok: boolean;
}

/** Conversation summary for the sidebar. */
export interface ChatV2ConversationSummary {
  conversationId: string;
  title: string;
  lastMessage: string;
  lastMessageTimestamp: string;
  messageCount: number;
  createdAt: string;
  planStatus?: AIChatPlanStatus;
  activePlanId?: string;
  runtimeStatus?: ChatV2RuntimeStatus;
}

/** Single message view rendered by the UI. */
export interface ChatV2MessageView {
  id: string;
  conversationId: string;
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  timestamp: string;
  messageType: MessageType;
  model?: string;
  tokensUsed?: number;
  metadata?: ChatV2MessageMetadata;
}

/**
 * Full persisted detail of ONE tool call, fetched on demand by the renderer's
 * tool-call detail popup (AI_CHAT_V2_TOOL_CALL_DETAIL). The transcript card
 * only shows bounded summary/preview data; this view is the backend query
 * result for the click-the-tool-name popup and carries the UNABRIDGED request
 * arguments plus whatever result data was persisted for the call.
 */
export interface ChatV2ToolCallDetailView {
  toolCallId: string;
  toolName: string;
  /** Full request arguments as persisted on the tool_call row (no truncation). */
  arguments: Record<string, unknown> | null;
  /** ISO timestamp of the tool_call row, or null when unparsable. */
  callTimestamp: string | null;
  /**
   * Persisted result for the call, or null when no result row exists yet
   * (still running, or the result row failed to persist).
   */
  result: {
    status: "success" | "error";
    success: boolean;
    executionTimeMs: number | null;
    summary: string | null;
    error: string | null;
    /** Full inline result payload when the result was not externalized. */
    toolResult: Record<string, unknown> | null;
    /** Receipt/projection text stored as the result row content. */
    resultContent: string | null;
    /** Bounded preview of an externalized output. */
    toolOutputPreview: string | null;
    /** Reference to the preserved full output, when one was captured. */
    outputId: string | null;
    capturedBytes: number | null;
    toolOutputPreservation: "complete" | "partial" | "unavailable" | null;
    /** ISO timestamp of the tool_result row, or null when absent. */
    resultTimestamp: string | null;
  } | null;
}

export interface ChatV2HistoryResponse {
  conversationId: string;
  messages: ChatV2MessageView[];
  totalMessages: number;
  runtimeStatus: ChatV2RuntimeStatus;
  /** Non-terminal queued messages so the renderer can rebuild pending
   * bubbles after a reload/conversation switch (FR-43). */
  pendingMessages?: AIChatPendingMessageView[];
}

/** App-level stream chunk sent over IPC to the renderer. */
export type ChatV2StreamEventType =
  | "start"
  | "token"
  | "reasoning_delta"
  | "tool_call_delta"
  | "tool_call"
  | "tool_progress"
  | "tool_result"
  | "plan_state"
  | "ask_user_question"
  | "plan_submitted"
  | "plan_approved"
  | "plan_rejected"
  | "plan_blocked_tool"
  | "plan_changes_requested"
  | "retry_connect"
  | "recovery_status"
  | "usage_update"
  | "error"
  | "cancelled"
  | "complete"
  | "goal_state"
  | "goal_iteration"
  | "goal_evidence"
  | "goal_verification"
  | "direction_updated"
  | "task_execution_state";

export interface ChatV2StreamChunk {
  eventType: ChatV2StreamEventType;
  conversationId: string;
  messageId?: string;
  contentDelta?: string;
  /** reasoning_delta: incremental safe-to-show reasoning text. */
  reasoningDelta?: string;
  /** complete: final accumulated reasoning when live deltas were missed. */
  reasoningContent?: string;
  fullContent?: string;
  model?: string;
  finishReason?: string | null;
  errorMessage?: string;
  /** Machine-readable error code for error chunks (e.g. GeneratedImageReferenceErrorCode values). */
  readonly errorCode?: string;
  images?: ChatV2GeneratedImage[];
  toolCallId?: string;
  toolName?: string;
  toolArguments?: Record<string, unknown>;
  toolResult?: Record<string, unknown>;
  replacesPermissionPromptForToolId?: string;
  /** tool_progress: lifecycle phase of a long-running tool. */
  phase?: "queued" | "running" | "fetching" | "extracting" | "finalizing";
  /** tool_progress: human-readable status message (i18n key or English fallback). */
  progressMessage?: string;
  /** tool_progress: 0..1 progress fraction, or undefined when indeterminate. */
  progressFraction?: number;
  /** tool_progress: count of items processed so far, when known. */
  partialCount?: number;
  /** tool_progress: total items expected, when known. */
  expectedCount?: number;
  /** tool_progress: epoch ms when this progress update was emitted. */
  progressTimestamp?: number;
  planState?: AIChatPlanStateView;
  /** Present on plan_state chunks when transition was auto-initiated by EnterPlanMode. */
  autoEntered?: boolean;
  /** Rationale supplied by the model when calling EnterPlanMode. */
  rationale?: string;
  /**
   * Opaque refs of the archived passages accepted for this turn (§13.3).
   * Emitted on `start` so the renderer clears ONLY the accepted chips and
   * retains the drafts whose sources could not be resolved or fit.
   */
  historySelectionAcceptedIds?: readonly string[];
  /**
   * Submitted refs whose source revision moved (§4.2, AC-18). Nothing was
   * quoted for these; the renderer marks the surviving chips for explicit
   * user re-confirmation.
   */
  historySelectionChangedIds?: readonly string[];
  historySelectionRejectedIds?: readonly string[];
  question?: AIChatPlanQuestionView;
  planVersion?: AIChatPlanVersionView;
  retryAttempt?: number;
  retryMaxAttempts?: number;
  retryDelayMs?: number;
  // Recovery fields — present on recovery_status chunks emitted by the
  // seven-layer recovery strategy. See AIChatQueryRecoveryStatusEvent.
  recoveryLayer?: AIChatRecoveryLayer;
  recoveryReason?: AIChatRecoveryReason;
  recoveryAttempt?: number;
  recoveryMaxAttempts?: number;
  recoveryDelayMs?: number;
  recoveryElapsedMs?: number;
  recoveryOriginalModel?: string;
  recoveryCurrentModel?: string;
  recoveryFallbackModel?: string;
  recoveryMessage?: string;
  // Usage fields — present on usage_update chunks emitted at the end of each
  // model round when the server returns token counts.
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  // Goal/loop event payloads (present only on goal_* chunks).
  goalState?: ChatV2GoalStateEvent;
  goalIteration?: ChatV2GoalIterationEvent;
  goalEvidence?: ChatV2GoalEvidenceEvent;
  goalVerification?: ChatV2GoalVerificationEvent;
  // direction_updated: ids/offset only — never steering content (§11.5).
  directionBoundary?: AIChatSafeBoundary;
  directionPendingMessageIds?: string[];
  directionContentOffset?: number;
  // Task execution payload (present only on task_execution_state chunks).
  taskExecutionState?: ChatV2TaskExecutionStateEvent;
}

/**
 * Main->renderer broadcast emitted after an automatic full compact completes
 * (context reached the threshold fraction of the model's window). The
 * renderer drops the context badge to the summary's token estimate — same
 * behavior as the manual compact button.
 */
export interface ChatV2AutoCompactedEvent {
  readonly conversationId: string;
  /** Estimated tokens of the compact summary — the new context baseline. */
  readonly outputTokenEstimate: number;
  /** Model that produced the summary, when known. */
  readonly model?: string;
  readonly occurredAt: string;
}

// ---------------------------------------------------------------------------
// Pending message queue & steering (message-queue PRD §10 / technical design §7)
// ---------------------------------------------------------------------------

/** Lifecycle status of a durably queued message. */
export type AIChatPendingMessageStatus =
  | "queued"
  | "steering"
  | "applied"
  | "dispatching"
  | "sent"
  | "paused"
  | "cancelled"
  | "failed";

/** Safe boundaries where the query loop may consume steering instructions. */
export type AIChatSafeBoundary =
  | "before_model"
  | "after_model"
  | "before_tool"
  | "after_tool"
  | "before_complete";

/**
 * Sanitized, renderer-facing view of one pending message. Never carries
 * modelContent, request options, claim tokens, or attachment bytes.
 */
export interface AIChatPendingMessageView {
  readonly pendingMessageId: string;
  readonly conversationId: string;
  readonly clientRequestId: string;
  /** Monotonic FIFO sequence — the database primary key. */
  readonly sequence: number;
  readonly content: string;
  readonly status: AIChatPendingMessageStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly attachmentMetadata?: readonly ChatV2AttachmentMetadata[];
  readonly canSteer: boolean;
  readonly steeringBoundary?: AIChatSafeBoundary;
  readonly activeAssistantMessageId?: string;
  readonly sentMessageId?: string;
  readonly failureCode?: string;
  readonly failureMessage?: string;
  readonly recoveryReason?: string;
}

/** Result of a pending-message create. */
export interface AIChatPendingCreateResult {
  readonly conversationId: string;
  /** queued | paused | dispatch_scheduled (a drain was scheduled). */
  readonly disposition: "queued" | "paused" | "dispatch_scheduled";
  readonly pendingMessage: AIChatPendingMessageView;
}

/**
 * Main->renderer lifecycle event for a pending message. A refresh hint —
 * renderer correctness never depends on receiving every event (history and
 * pending-list IPC reconstruct current state).
 */
export interface AIChatPendingMessageEvent {
  readonly conversationId: string;
  readonly pendingMessageId: string;
  readonly status: AIChatPendingMessageStatus;
  readonly occurredAt: string;
  readonly pendingMessage?: AIChatPendingMessageView;
  readonly reasonCode?: string;
}

/** Metadata on a delivered user row that was applied as steering. */
export interface ChatV2SteeringMetadata {
  readonly pendingMessageId: string;
  readonly clientRequestId: string;
  readonly targetAssistantMessageId: string;
  readonly boundary: AIChatSafeBoundary;
  readonly appliedAt: string;
}

/**
 * Marker for where the visible assistant content changed direction. The
 * renderer splits the final assistant content at these offsets to insert a
 * localized "Direction updated" marker; the offsets never enter model context.
 */
export interface ChatV2DirectionTransition {
  readonly contentOffset: number;
  readonly boundary: AIChatSafeBoundary;
  readonly pendingMessageIds: readonly string[];
  readonly occurredAt: string;
}

/**
 * Incremental-compaction run lifecycle broadcast (technical-design §13.1).
 * Emitted on AI_CHAT_V2_COMPACTION_PROGRESS whenever a run starts, packs a
 * section, publishes a generation, pauses, fails, or is cancelled. The
 * renderer uses it to drive the compaction status badge without polling.
 */
export interface ChatV2CompactionProgressEvent {
  readonly conversationId: string;
  /** Run id assigned by the coordinator. */
  readonly runId: string;
  /** Current run state: queued|running|paused|cancelled|failed|completed. */
  readonly state: string;
  /** Generation id, once a generation is published. */
  readonly generationId?: string;
  /** Sections packed so far in this run. */
  readonly sectionsPacked: number;
  /** Epoch-ms of the event (trusted main-process timestamp). */
  readonly occurredAt: string;
  /** Optional human-readable message (i18n key or English fallback). */
  readonly message?: string;
}
