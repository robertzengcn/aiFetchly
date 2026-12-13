/**
 * Scheduled-path untrusted enforcement (technical design §12.3). Inserted
 * AFTER `canAutoApproveScheduledTool` allows a tool and BEFORE
 * `SkillExecutor.execute` — including when the conversation mode is
 * full_access, which cannot bypass the taint gate.
 */
import { isSinkTool, DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN, DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN } from "@/config/untrustedToolPolicy";
import type { UntrustedActionGateService } from "@/service/untrustedContent/UntrustedActionGateService";
import type { ScheduledRunSafetyTracker } from "@/service/untrustedContent/ScheduledRunSafetyTracker";
import type { AiMessageTaskToolPolicy } from "@/entityTypes/aiMessageTaskTypes";
import type { ToolExecutionResult } from "@/api/aiChatApi";
import { recordUntrustedToolResult, getInjectionSignalFromResult } from "@/service/untrustedContent/UntrustedResultRecorder";
import { AIChatTaintModule } from "@/modules/AIChatTaintModule";

export interface ScheduledGateContext {
  readonly conversationId?: string;
  readonly toolCallId?: string;
}

export type ScheduledGateOutcome =
  | { action: "proceed" }
  | { action: "permissionPrompt"; toolResult: ToolExecutionResult }
  | { action: "blocked"; toolResult: ToolExecutionResult };

export interface EnforceScheduledGateParams {
  readonly gate: UntrustedActionGateService;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly context: ScheduledGateContext;
  readonly taskRunId?: number | null;
  readonly optInValid?: boolean;
  readonly safetyTracker: ScheduledRunSafetyTracker;
  readonly taskPolicy: {
    readonly maxUntrustedEmailActionsPerRun?: number;
    readonly maxUntrustedFileWritesPerRun?: number;
  };
}

const EMAIL_SINK_TOOLS = new Set([
  "send_email_reply",
  "start_email_send_task",
  "send_email_forward",
  "draft_outbound_email_batch",
]);

function countEntries(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "string") {
    return value.split(/[,;\s]+/).filter((part) => part.length > 0).length;
  }
  if (value && typeof value === "object") return 1;
  return 0;
}

/**
 * U16: static effect size of a sink call — how many email actions / file
 * writes it will perform. Batch tools count every recipient/item so the
 * per-run cap reserves real capacity BEFORE dispatch instead of counting
 * a whole batch as one. Server-resolved recipient lists
 * (email_search_task_id without an emails array) are statically unknown
 * and count as 1 here; the post-execution result count corrects the
 * tally (see recordScheduledSinkExecution).
 */
export function resolveSinkEffectCounts(
  toolName: string,
  args: Record<string, unknown>
): { emailActions: number; fileWrites: number } {
  if (EMAIL_SINK_TOOLS.has(toolName)) {
    let total = 0;
    for (const key of ["emails", "recipients", "to", "cc", "bcc"]) {
      total += countEntries(args[key]);
    }
    for (const key of ["items", "drafts", "messages"]) {
      total += countEntries(args[key]);
    }
    return { emailActions: Math.max(1, total), fileWrites: 0 };
  }
  if (toolName === "file_write" || toolName === "file_edit") {
    return { emailActions: 0, fileWrites: 1 };
  }
  if (toolName === "attach_local_images") {
    const total =
      countEntries(args.images) +
      countEntries(args.file_paths) +
      countEntries(args.filePaths) +
      countEntries(args.paths);
    return { emailActions: 0, fileWrites: Math.max(1, total) };
  }
  return { emailActions: 0, fileWrites: 0 };
}

/** Post-execution count override from batch result fields, when present. */
function resultEmailCount(result: ToolExecutionResult): number | null {
  const payload = result.result as Record<string, unknown> | undefined;
  if (!payload || typeof payload !== "object") return null;
  for (const key of ["draft_count", "recipient_count", "sent_count", "count"]) {
    const value = payload[key];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      return Math.floor(value);
    }
  }
  return null;
}

/**
 * Evaluates the taint gate for a scheduled sink call and maps the decision to
 * the loop's result vocabulary. Caps come from the task row (defaults 20/20).
 */
export async function enforceScheduledUntrustedGate(
  params: EnforceScheduledGateParams,
): Promise<ScheduledGateOutcome> {
  const { toolName } = params;
  if (!isSinkTool(toolName)) {
    return { action: "proceed" };
  }
  const emailCap =
    params.taskPolicy.maxUntrustedEmailActionsPerRun ??
    DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN;
  const fileCap =
    params.taskPolicy.maxUntrustedFileWritesPerRun ??
    DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN;
  const effectCounts = resolveSinkEffectCounts(toolName, params.args);
  const decision = await params.gate.evaluate({
    conversationId: params.context.conversationId ?? "",
    toolName,
    args: params.args,
    origin: "scheduled",
    taskRunId: params.taskRunId ?? null,
    toolCallId: params.context.toolCallId,
    optInValid: params.optInValid,
    caps: {
      emailUsed: executedCount(params.safetyTracker, "emailActions"),
      fileUsed: executedCount(params.safetyTracker, "fileWrites"),
      emailCap,
      fileCap,
      // U16: reserve this call's actual effect size before dispatch.
      requestedEmailActions: effectCounts.emailActions,
      requestedFileWrites: effectCounts.fileWrites,
    },
  });

  if (decision.action === "block") {
    params.safetyTracker.recordSinkBlocked(toolName, decision.decisionKind === "blocked_provenance" ? "provenance" : decision.decisionKind === "blocked_cap" ? "cap" : "gate");
    return {
      action: "blocked",
      toolResult: {
        tool_call_id: params.context.toolCallId ?? toolName,
        tool_name: toolName,
        success: false,
        result: {
          error:
            decision.blockMessage ??
            "Blocked by untrusted-content safety policy.",
          blocked_by_untrusted_gate: true,
          taintDecision: decision.decisionKind,
        },
        execution_time_ms: 0,
      },
    };
  }
  if (decision.action === "pause") {
    params.safetyTracker.recordSinkPaused(toolName, decision.decisionKind === "blocked_escalation" ? "escalation" : "no_opt_in");
    return {
      action: "permissionPrompt",
      toolResult: {
        tool_call_id: params.context.toolCallId ?? toolName,
        tool_name: toolName,
        success: false,
        result: {
          error: "Permission required",
          needsPermissionPrompt: true,
          // U03: the scheduled pause card carries the one-shot contract and
          // the taint provenance preview so the renderer renders the
          // provenance card instead of a generic prompt.
          oneShotOnly: decision.oneShotOnly === true,
          ...(decision.promptPreview
            ? { taintProvenance: decision.promptPreview }
            : {}),
          ...(decision.blockMessage ? { gateReason: decision.blockMessage } : {}),
        },
        execution_time_ms: 0,
      },
    };
  }
  // "normal" / "allow": proceed. Track cap usage optimistically — the caller
  // records the actual execution via recordScheduledSinkExecution.
  return { action: "proceed" };
}

function executedCount(tracker: ScheduledRunSafetyTracker, kind: "emailActions" | "fileWrites"): number {
  const digest = tracker.buildDigest();
  return kind === "emailActions"
    ? digest.sinksExecuted.emailActions
    : digest.sinksExecuted.fileWrites;
}

/**
 * Records an executed sink into the per-run counters. Counts the call's
 * ACTUAL effect size (batch recipients/items), preferring the result's
 * reported count when the tool returns one (server-resolved batches).
 * Callers must invoke this only for successful executions (U16).
 */
export function recordScheduledSinkExecution(
  tracker: ScheduledRunSafetyTracker,
  toolName: string,
  args: Record<string, unknown> = {},
  result?: ToolExecutionResult
): void {
  const counts = resolveSinkEffectCounts(toolName, args);
  let emailActions = counts.emailActions;
  if (emailActions > 0 && result) {
    const reported = resultEmailCount(result);
    if (reported !== null) emailActions = reported;
  }
  if (emailActions > 0) {
    tracker.recordSinkExecuted("emailActions", emailActions);
    return;
  }
  if (counts.fileWrites > 0) {
    tracker.recordSinkExecuted("fileWrites", counts.fileWrites);
    return;
  }
  tracker.recordSinkExecuted("other");
}

export interface RecordScheduledUntrustedParams {
  readonly conversationId: string | undefined;
  readonly toolName: string;
  readonly args: Record<string, unknown>;
  readonly result: ToolExecutionResult;
  readonly safetyTracker: ScheduledRunSafetyTracker;
}

/**
 * Post-execution: records the untrusted source into the taint ledger (shared
 * recorder), bumps the per-run counters, and feeds the injection signal.
 */
export async function recordScheduledUntrustedResult(
  params: RecordScheduledUntrustedParams,
): Promise<void> {
  const { result, toolName } = params;
  if (params.conversationId) {
    try {
      await recordUntrustedToolResult(toolName, params.args, result, {
        conversationId: params.conversationId,
      });
    } catch {
      // recording must never fail the run
    }
  }
  const signal = getInjectionSignalFromResult(result);
  if (signal === null) {
    return;
  }
  params.safetyTracker.recordSourceRead(signal.sourceOrigin);
  if (signal.injectionDetected) {
    params.safetyTracker.recordInjectionWarning(signal.injectionCategory ?? "other");
  }
  // Best-effort audit of the injection signal for the circuit breaker query.
  try {
    await new AIChatTaintModule().recordSinkAudit({
      conversationId: params.conversationId ?? "",
      taskRunId: null,
      toolName,
      taintLevel: signal.injectionDetected ? "high" : "low",
      decision: signal.injectionDetected ? "blocked_provenance" : "allowed_normal",
      sourceOrigins: [signal.sourceOrigin],
      provenanceFlags: signal.injectionDetected ? ["injection_detected"] : null,
    });
  } catch {
    // never fail the run over audit writes
  }
}
