// src/entityTypes/aiMessageTaskTypes.ts

/**
 * Type definitions for the AI Message Task feature.
 */

/** Status of an AI message task configuration. */
export type AiMessageTaskStatus = "active" | "inactive" | "deleted";

/** Status of an AI message task scheduled run. */
export type AiMessageTaskRunStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "blocked_by_policy"
  | "timeout"
  // Recovery-visible states used by the scheduler (technical-design §9.4).
  | "waiting_for_conversation"
  | "coalesced"
  | "interrupted"
  // Task-completion-policy V1 statuses (technical-design §6.1).
  // `incomplete`: enrolled execution ended without verified completion;
  //   manual rows require neither task ID nor scheduled run ID (FR-12/24).
  // `needs_user_input`: terminal needs-input when no resumable handle
  //   remains (FR-07/12).
  | "incomplete"
  | "needs_user_input";

/** Structured error codes for AI message task runs. */
export type AiMessageTaskErrorCode =
  | "AI_DISABLED"
  | "TASK_NOT_FOUND"
  | "MODEL_UNAVAILABLE"
  | "TOOL_NOT_ALLOWED"
  | "TOOL_BLOCKED_BY_CATEGORY"
  | "TOOL_LIMIT_EXCEEDED"
  | "RUNTIME_TIMEOUT"
  | "REMOTE_AI_ERROR"
  | "TOOL_EXECUTION_FAILED"
  | "CONVERSATION_CONTINUE_FAILED";

/** Tool policy stored on each AI message task. */
export interface AiMessageTaskToolPolicy {
  readonly allowedTools: readonly string[];
  readonly autoApproveTools: boolean;
  /** Imported / marketplace skills may run unattended when true. */
  readonly allowSkills: boolean;
  /** MCP tools (mcp_* prefix) may run unattended when true. */
  readonly allowMcp: boolean;
  /** run_subagent may run unattended when true. */
  readonly allowSubagents: boolean;
  readonly maxToolCalls: number;
  readonly maxRuntimeMs: number;
  readonly maxContinueCalls: number;
  /** Task id, for taint audit rows and opt-in binding recomputation. */
  readonly taskId?: number;
  /** Task prompt, for the §12.2 opt-in binding hash recomputation. */
  readonly taskMessage?: string;
  /** Raw UntrustedSinkOptInRecord JSON from the task row (§12.1). */
  readonly untrustedSinkOptInJson?: string | null;
  /** Per-run caps after taint (§12.1; defaults 20/20). */
  readonly maxUntrustedEmailActionsPerRun?: number;
  readonly maxUntrustedFileWritesPerRun?: number;
}

/** Default values for tool policy fields. */
export const AI_MESSAGE_TASK_DEFAULTS = {
  model: "auto",
  autoApproveTools: false,
  allowedTools: [] as readonly string[],
  allowSkills: false,
  allowMcp: false,
  allowSubagents: false,
  maxToolCalls: 10,
  maxRuntimeMs: 300_000,
  maxContinueCalls: 10,
} as const;

/** Create-task request payload from the frontend. */
export interface CreateAiMessageTaskRequest {
  readonly name: string;
  readonly description?: string;
  readonly message: string;
  readonly systemPrompt?: string;
  readonly model?: string;
  readonly conversationId?: string;
  readonly allowedTools?: readonly string[];
  readonly autoApproveTools?: boolean;
  readonly maxToolCalls?: number;
  readonly maxRuntimeMs?: number;
  readonly maxContinueCalls?: number;
  /** Absolute folder the scheduled AI message may read and write. */
  readonly workspacePath?: string | null;
  /**
   * UCS-15/16: UI-only typed opt-in. Validated (phrase + sink list) and the
   * binding hash computed main-process-side; AI tools can never supply it.
   */
  readonly untrustedSinkOptIn?: {
    readonly confirmedPhrase: string;
    readonly sinkTools: readonly string[];
  } | null;
}

/** Update-task request payload from the frontend. */
export interface UpdateAiMessageTaskRequest {
  readonly id: number;
  readonly name?: string;
  readonly description?: string;
  readonly message?: string;
  readonly systemPrompt?: string;
  readonly model?: string;
  readonly conversationId?: string;
  readonly allowedTools?: readonly string[];
  readonly autoApproveTools?: boolean;
  readonly maxToolCalls?: number;
  readonly maxRuntimeMs?: number;
  readonly maxContinueCalls?: number;
  readonly status?: AiMessageTaskStatus;
  /** Absolute folder, or null to clear the scheduled workspace. */
  readonly workspacePath?: string | null;
  /** UCS-15/16: fresh UI-only opt-in (validated); see CreateAiMessageTaskRequest. */
  readonly untrustedSinkOptIn?: {
    readonly confirmedPhrase: string;
    readonly sinkTools: readonly string[];
  } | null;
}

export interface UpdateAiMessageTaskResult {
  readonly optInCleared: boolean;
}

/** Summary of a schedulable built-in tool for the UI catalog. */
export interface SchedulableAiToolSummary {
  readonly name: string;
  readonly description: string;
  readonly permissionCategory: string;
  readonly source: "built-in";
  readonly requiresConfirmation: boolean;
  readonly schedulable: boolean;
  readonly autoApproveAllowed: boolean;
  readonly blockedReason?: string;
  readonly riskLevel: "low" | "medium" | "high" | "blocked";
  /** UCS-15: output contains third-party content (taint source). */
  readonly isUntrustedSource?: boolean;
  /** UCS-15: side-effect tool that may run unattended after taint. */
  readonly isSink?: boolean;
  /** UCS-17b: capability-changing tool — never auto-approved after taint. */
  readonly isEscalation?: boolean;
}

/** Runtime decision for a single tool call in scheduled mode. */
export interface ScheduledToolDecision {
  readonly allowed: boolean;
  readonly reason?: string;
  readonly riskLevel: "low" | "medium" | "high" | "blocked";
  /** True when the tool is a gated high-impact/automation tool not in the
   * task's allowedTools. The scheduled executor should synthesize a
   * needsPermissionPrompt result and pause for the user instead of failing
   * closed. Absent/undefined for permanently-blocked and auto-approved tools. */
  readonly requiresInteractivePermission?: boolean;
}

/** Metadata for a blocked tool call stored in the run log. */
export interface BlockedToolCallRecord {
  readonly toolName: string;
  readonly toolCallId: string;
  readonly reason: string;
  readonly timestamp: string;
  readonly args?: Record<string, unknown>;
}
