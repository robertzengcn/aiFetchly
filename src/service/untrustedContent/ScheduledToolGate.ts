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
  const decision = await params.gate.evaluate({
    conversationId: params.context.conversationId ?? "",
    toolName,
    args: params.args,
    origin: "scheduled",
    taskRunId: params.taskRunId ?? null,
    optInValid: params.optInValid,
    caps: {
      emailUsed: executedCount(params.safetyTracker, "emailActions"),
      fileUsed: executedCount(params.safetyTracker, "fileWrites"),
      emailCap,
      fileCap,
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

/** Records an executed sink into the per-run counters. */
export function recordScheduledSinkExecution(
  tracker: ScheduledRunSafetyTracker,
  toolName: string,
): void {
  const EMAIL_SINKS = new Set([
    "send_email_reply",
    "start_email_send_task",
    "send_email_forward",
    "draft_outbound_email_batch",
  ]);
  if (EMAIL_SINKS.has(toolName)) {
    tracker.recordSinkExecuted("emailActions");
    return;
  }
  if (toolName === "file_write" || toolName === "file_edit") {
    tracker.recordSinkExecuted("fileWrites");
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
