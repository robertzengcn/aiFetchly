import { AiChatApi, type ToolExecutionResult } from "@/api/aiChatApi";
import { SkillRegistry } from "@/config/skillsRegistry";
import { SkillExecutor } from "@/service/SkillExecutor";
import { AIChatQueryLoop } from "@/service/AIChatQueryLoop";
import type { AIChatQueryLoopDeps } from "@/service/AIChatQueryLoop";
import { AIChatQueryEngine } from "@/service/AIChatQueryEngine";
import { AIChatModelFallbackService } from "@/service/AIChatModelFallbackService";
import { AIChatModelCatalogService } from "@/service/AIChatModelCatalogService";
import { canAutoApproveScheduledTool } from "@/service/ScheduledAiToolPolicy";
import type { AiMessageTaskToolPolicy } from "@/entityTypes/aiMessageTaskTypes";
import type { UntrustedSinkOptInRecord } from "@/entityTypes/untrustedContentTypes";
import { isOptInValidForTool } from "@/service/untrustedContent/ScheduledLoopOptInService";
import {
  enforceScheduledUntrustedGate,
  recordScheduledSinkExecution,
  recordScheduledUntrustedResult,
} from "@/service/untrustedContent/ScheduledToolGate";
import { ScheduledRunSafetyTracker } from "@/service/untrustedContent/ScheduledRunSafetyTracker";
import { UntrustedActionGateService } from "@/service/untrustedContent/UntrustedActionGateService";
import {
  DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN,
  DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN,
  isSinkTool,
} from "@/config/untrustedToolPolicy";
import type { ChatToolApprovalMode } from "@/entityTypes/aiChatV2Types";
import type { SkillDefinition } from "@/entityTypes/skillTypes";
import { AIChatRequestBudgetService } from "@/service/AIChatRequestBudgetService";
import type { ModelLimitResolver } from "@/service/AIChatRequestBudgetService";
import { dispatchSectionSummarize } from "@/service/AIChatSummarizeDispatch";
import { AIChatCompactionCoordinator } from "@/service/AIChatCompactionCoordinator";
import { AIChatContextAssembler } from "@/service/AIChatContextAssembler";
import { AIChatCompactionModule } from "@/modules/AIChatCompactionModule";
import { AIChatArchiveModule } from "@/modules/AIChatArchiveModule";
import { AIChatToolApprovalModule } from "@/modules/AIChatToolApprovalModule";
import { ToolResultModule } from "@/modules/ToolResultModule";
import { AiMessageTaskModule } from "@/modules/AiMessageTaskModule";

/**
 * Builds production {@link AIChatQueryEngine} instances for non-interactive
 * execution paths (the scheduled-loop runner), without importing the Chat V2
 * IPC handler (technical-design §13.1).
 *
 * The interactive Chat V2 path keeps its own singleton engine in
 * ai-chat-v2-ipc.ts. This factory produces a dedicated engine per scheduled
 * occurrence so its abort lifecycle is run-scoped and cannot collide with an
 * interactive turn on the same engine instance. The shared
 * {@link AIChatConversationTurnCoordinator} prevents separate instances from
 * racing on one conversation (design §13.2).
 */
/**
 * Process-wide cached model catalog for scheduled engines. Mirrors the
 * interactive IPC's `getCompactModelCatalog` singleton: every scheduled task
 * shares one catalog so we don't refetch `/api/ai/v1/models` per
 * `createScheduled()` call. `resolveLimits` is safe on an unloaded catalog
 * (returns a fallback), and `ensureLoaded()` is idempotent, so the first
 * scheduled task pays the fetch and subsequent tasks reuse it.
 */
let scheduledModelCatalog: AIChatModelCatalogService | null = null;

function getScheduledModelCatalog(): AIChatModelCatalogService {
  if (!scheduledModelCatalog) {
    scheduledModelCatalog = new AIChatModelCatalogService();
  }
  return scheduledModelCatalog;
}

export class AIChatQueryEngineFactory {
  private safetyTracker: ScheduledRunSafetyTracker = new ScheduledRunSafetyTracker({
    emailCap: DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN,
    fileCap: DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN,
  });
  private taskRunId: number | null = null;
  private scheduledConversationId: string | undefined = undefined;

  /** Per-run safety tracker for the current scheduled engine (UCS-18). */
  getSafetyTracker(): ScheduledRunSafetyTracker {
    return this.safetyTracker;
  }

  /**
   * Create a dedicated engine for a scheduled occurrence. Tool exposure AND
   * execution are task-scoped (FR-16): only allowlisted, policy-approved
   * built-in tools are advertised to the model and run with auto-approval;
   * everything else is filtered out of the catalog and, as a backstop, returns
   * a structured failed tool result if somehow called. No interactive
   * permission prompt is ever shown.
   *
   * Optional interactive services (compact agent, auto-dream) are omitted — the
   * engine runs fine without them; all deps are optional.
   */
  async createScheduled(
    policy: AiMessageTaskToolPolicy,
    conversationId?: string,
    safetyTracker?: ScheduledRunSafetyTracker,
    taskRunId?: number
  ): Promise<AIChatQueryEngine> {
    this.taskRunId = taskRunId ?? null;
    this.scheduledConversationId = conversationId;
    this.safetyTracker =
      safetyTracker ??
      new ScheduledRunSafetyTracker({
        emailCap:
          policy.maxUntrustedEmailActionsPerRun ??
          DEFAULT_MAX_UNTRUSTED_EMAIL_ACTIONS_PER_RUN,
        fileCap:
          policy.maxUntrustedFileWritesPerRun ??
          DEFAULT_MAX_UNTRUSTED_FILE_WRITES_PER_RUN,
      });
    // Resolve the conversation's approval mode ONCE so the catalog filter and
    // the execution backstop agree, and to avoid a Token read per tool call.
    // null when the conversation has no mode set or conversationId is absent —
    // preserves the pre-existing per-task gating for legacy callers/tests.
    //
    // Scheduled loops use getModeForScheduledRunner (not the interactive
    // getMode): BackgroundScheduler can fire a catch-up occurrence at app
    // startup as the FIRST reader of the conversation's mode, before the user
    // re-opens the chat. The scheduled-runner variant honors persisted
    // full_access for conversations with an active scheduled loop — the user
    // configured that loop to run unattended — and fails safe (returns the
    // default mode) on a transient DB error rather than auto-approving on
    // unknown state. PRD §4.3 override (2026-09-29): full_access persists
    // across restarts, so the interactive getMode no longer downgrades it.
    const approvalMode: ChatToolApprovalMode | null = conversationId
      ? await new AIChatToolApprovalModule().getModeForScheduledRunner(
          conversationId
        )
      : null;
    // §11 coordinator with a provider-backed summarize callback. The engine's
    // post-turn hook calls requestCompactionForTurn (§12 incremental path);
    // when AI is disabled or the provider call fails, the coordinator cancels
    // the run and the engine keeps the legacy behavior.
    //
    // Wire the live model catalog resolver so the dispatch caps max_tokens at
    // min(sectionOutputCapTokens, realModel.outputLimit) instead of the
    // UNKNOWN_MODEL_FALLBACK_LIMITS outputLimit (1,024). Without this, a
    // CJK-dense section summary truncates mid-string at the 1,024-token fallback
    // and the coordinator's schema-repair ladder cannot fix the truncation.
    const modelCatalog = getScheduledModelCatalog();
    await modelCatalog.ensureLoaded();
    const modelLimitResolver: ModelLimitResolver = (model) =>
      modelCatalog.resolveLimits(model);
    const coordinator = new AIChatCompactionCoordinator({
      summarize: async (
        systemPrompt: string,
        userPrompt: string,
        model?: string
      ): Promise<string> =>
        dispatchSectionSummarize({
          systemPrompt,
          userPrompt,
          model,
          modelLimitResolver,
          completeChat: (request) =>
            new AiChatApi().openAIChatCompletion(request),
        }),
      // Section capacity allocation (§8.3) must size against the real model
      // window too, not just the dispatch preflight — otherwise a small-context
      // model gets an oversized section packed for the 8,192-token fallback
      // and the dispatch preflight rejects it, wasting a reduction attempt.
      modelLimitResolver,
    });
    // §12 assembler with the compaction reader + archive access: reads the
    // active generation's composite boundary + bounded overview instead of
    // the legacy timestamp-only trim, and retains token-budgeted complete
    // turns (FR-05). Degrades gracefully when nothing is published/indexed.
    const assembler = new AIChatContextAssembler({
      compactionReader: new AIChatCompactionModule(),
      archiveModule: new AIChatArchiveModule(),
      // T14: substitute bounded projections for oversized legacy rows.
      projectionLookup: new ToolResultModule().asLegacyProjectionLookup(),
    });
    return new AIChatQueryEngine(this.createQueryLoop(policy, approvalMode), {
      toolFilter: (name) => this.isToolAllowed(name, policy, approvalMode),
      compactionCoordinator: coordinator,
      contextAssembler: assembler,
      // U03: recheck the scheduled hard requirements with CURRENT state when
      // a paused sink is approved and resumed — provenance blocks, caps,
      // unknown ledger state, and mid-run consent revocation stay binding.
      resumeGateCheck: async ({ toolName, args }) => {
        if (!isSinkTool(toolName)) return null;
        const gateOutcome = await enforceScheduledUntrustedGate({
          gate: new UntrustedActionGateService(),
          toolName,
          args,
          context: {
            conversationId: this.scheduledConversationId,
            toolCallId: toolName,
          },
          // U16: audit rows carry the REAL run id (threaded by the runner);
          // never substitute the task id.
          taskRunId: this.taskRunId ?? null,
          optInValid: await this.computeOptInValidFresh(policy, toolName),
          safetyTracker: this.safetyTracker,
          taskPolicy: policy,
        });
        return gateOutcome.action === "proceed" ? null : gateOutcome.toolResult;
      },
    });
  }

  /** Build the production query loop with task-scoped tool enforcement. */
  private createQueryLoop(
    policy: AiMessageTaskToolPolicy,
    approvalMode: ChatToolApprovalMode | null
  ): AIChatQueryLoop {
    const deps: AIChatQueryLoopDeps = {
      // Stage B §5.1: native provider iteration (callback form = facade).
      streamEvents: (request, options) => {
        const api = new AiChatApi();
        return api.openAIChatCompletionStreamEvents(request, options);
      },
      streamChatCompletion: (request, onChunk, options) => {
        const api = new AiChatApi();
        return api.openAIChatCompletionStream(request, onChunk, options);
      },
      executeTool: (name, args, context) =>
        this.executeScheduledTool(name, args, context, policy, approvalMode),
      getSkillDefinition: (name) => SkillRegistry.getSkill(name) ?? undefined,
      resolveFallbackModel: async ({ originalModel, currentModel, reason }) => {
        const svc = new AIChatModelFallbackService();
        return svc.resolve({ originalModel, currentModel, reason });
      },
      // §8.5 complete-request budget preflight: rejects a turn before the
      // model call when the assembled context exceeds the model's window.
      requestBudgetService: new AIChatRequestBudgetService(),
    };
    return new AIChatQueryLoop(deps);
  }

  /**
   * Task-scoped policy check shared by the catalog filter and the execution
   * guard. Built-in tools follow the curated allowlist; extended capabilities
   * (imported skills, MCP, subagents) follow separate task flags.
   */
  private isToolAllowed(
    name: string,
    policy: AiMessageTaskToolPolicy,
    approvalMode: ChatToolApprovalMode | null
  ): boolean {
    const skill = SkillRegistry.getSkill(name) ?? null;
    return canAutoApproveScheduledTool({
      skill,
      taskPolicy: policy,
      toolName: name,
      approvalMode,
    }).allowed;
  }

  /**
   * Task-scoped tool executor for scheduled (unattended) turns — the execution
   * backstop behind the catalog filter. Revalidates the tool against the task
   * policy and either runs it with auto-approval, pauses the run for an
   * interactive permission prompt (gated high-impact/automation tools not in
   * the allowlist), or returns a structured failed result for permanently
   * blocked tools so the model can continue (FR-16).
   */
  private async executeScheduledTool(
    name: string,
    args: Record<string, unknown>,
    context: Parameters<AIChatQueryLoopDeps["executeTool"]>[2],
    policy: AiMessageTaskToolPolicy,
    approvalMode: ChatToolApprovalMode | null
  ): Promise<ToolExecutionResult> {
    const skill = SkillRegistry.getSkill(name) ?? null;
    // Re-read Full access at the tool call. The mode is captured when the
    // engine is created, which can be before the user switches this
    // conversation to Full access. A later save must suppress the permission
    // card for this occurrence, including start_email_send_task.
    let mode = approvalMode;
    if (mode != null && mode !== "full_access" && context.conversationId) {
      try {
        const live = new AIChatToolApprovalModule().getMode(
          context.conversationId
        );
        if (live === "full_access") {
          mode = live;
        }
      } catch {
        // Keep the mode captured at engine creation if the token store
        // cannot be read.
      }
    }
    const decision = canAutoApproveScheduledTool({
      skill,
      taskPolicy: policy,
      toolName: name,
      approvalMode: mode,
    });

    // §12.3 + U03: the taint gate runs BEFORE the base-policy pause so a
    // gated tool's permission card still carries the hard taint requirements
    // (one-shot, provenance highlight). A gate pause/block always wins; the
    // base-policy pause otherwise still applies afterwards.
    // U16: when the pre-policy gate clears the call, the post-policy gate
    // is NOT re-evaluated (same args/state) — one decision, one audit row.
    let taintGateCleared = false;
    if (isSinkTool(name) && context.conversationId) {
      const gateOutcome = await enforceScheduledUntrustedGate({
        gate: new UntrustedActionGateService(),
        toolName: name,
        args,
        context,
        taskRunId: this.taskRunId ?? null,
        optInValid: await this.computeOptInValidFresh(policy, name),
        safetyTracker: this.safetyTracker,
        taskPolicy: policy,
      });
      if (gateOutcome.action !== "proceed") {
        return gateOutcome.toolResult;
      }
      taintGateCleared = true;
    }

    // Gated high-impact/automation tool not in the allowlist → pause for the
    // user. Synthesize the same needsPermissionPrompt result shape that
    // SkillExecutor produces so the loop's isPermissionPromptResult detection
    // fires and the turn parks in pendingPermissions. Never fail closed for a
    // tool the user could grant.
    if (!decision.allowed && decision.requiresInteractivePermission) {
      return this.permissionPromptResult(name, context, skill, args);
    }

    if (!decision.allowed) {
      return this.blockedToolResult(
        name,
        context,
        decision.reason ??
          `Tool "${name}" is blocked by the scheduled task policy.`
      );
    }

    // §12.3: taint gate AFTER the base scheduled policy allows — so
    // full_access can never bypass escalation pauses, provenance blocks,
    // per-run caps, or the high-taint opt-in requirement. Skipped when the
    // pre-policy gate already cleared this exact call (U16 dedupe).
    if (isSinkTool(name) && !taintGateCleared) {
      const outcome = await enforceScheduledUntrustedGate({
        gate: new UntrustedActionGateService(),
        toolName: name,
        args,
        context,
        taskRunId: this.taskRunId ?? null,
        optInValid: await this.computeOptInValidFresh(policy, name),
        safetyTracker: this.safetyTracker,
        taskPolicy: policy,
      });
      if (outcome.action !== "proceed") {
        return outcome.toolResult;
      }
    }

    const result = await SkillExecutor.execute(name, args, {
      ...context,
      skipPermissionCheck: true,
      // R03: trusted host state for the service-level scheduled-origin guard
      // in organization mutation tools. Never a model/tool argument.
      scheduledOrigin: true,
    });

    // UCS-17c/18 + U16: record the executed sink into the per-run counters
    // ONLY on success (failed attempts consume no cap), with the call's
    // actual effect size (batch recipients/items or the result's count).
    if (isSinkTool(name) && result.success !== false) {
      recordScheduledSinkExecution(this.safetyTracker, name, args, result);
    }
    if (context.conversationId) {
      await recordScheduledUntrustedResult({
        conversationId: context.conversationId,
        toolName: name,
        args,
        result,
        safetyTracker: this.safetyTracker,
      });
    }
    return result;
  }

  /**
   * §12.2 rule 4 (U03/U06): re-verify the opt-in binding against the LATEST
   * persisted task row at tool-call time — prompt or tool edits during a run
   * revoke consent mid-run. Fails closed to "no opt-in" on any mismatch or
   * read failure.
   */
  private async computeOptInValidFresh(
    policy: AiMessageTaskToolPolicy,
    toolName: string
  ): Promise<boolean> {
    let message = policy.taskMessage ?? "";
    let allowedTools = policy.allowedTools;
    let allowSkills = policy.allowSkills;
    let allowMcp = policy.allowMcp;
    let allowSubagents = policy.allowSubagents;
    let raw = policy.untrustedSinkOptInJson;
    if (policy.taskId) {
      try {
        const live = await new AiMessageTaskModule().getTask(policy.taskId);
        if (live) {
          message = live.message ?? message;
          allowedTools = new AiMessageTaskModule().parseAllowedTools(live);
          allowSkills = live.allow_skills === true;
          allowMcp = live.allow_mcp === true;
          allowSubagents = live.allow_subagents === true;
          raw = live.untrusted_sink_opt_in_json ?? null;
        }
      } catch {
        // Read failure → stale consent unknown → fail closed to "no opt-in".
        return false;
      }
    }
    if (!raw) {
      return false;
    }
    try {
      const record = JSON.parse(raw) as UntrustedSinkOptInRecord | null;
      return isOptInValidForTool(
        record,
        {
          message,
          allowedTools,
          allowSkills,
          allowMcp,
          allowSubagents,
        },
        toolName
      );
    } catch {
      return false;
    }
  }

  /**
   * Synthesize a permission-prompt {@link ToolExecutionResult} for a gated
   * scheduled tool call, mirroring SkillExecutor's permission-prompt result
   * shape so the loop pauses the turn and the existing permission-card UI
   * renders. The skill's buildPermissionPreview (if any) attaches a
   * metadata-only preview; items are display-only and re-validated by the
   * skill after approval.
   */
  private permissionPromptResult(
    name: string,
    context: Parameters<AIChatQueryLoopDeps["executeTool"]>[2],
    skill: SkillDefinition | null,
    args: Record<string, unknown>
  ): ToolExecutionResult {
    const preview = skill?.buildPermissionPreview?.(args);
    return {
      tool_call_id: context.toolCallId ?? name,
      tool_name: name,
      success: false,
      result: {
        error: "Permission required",
        needsPermissionPrompt: true,
        permissionCategory: skill?.permissionCategory,
        ...(preview ? { permissionPreview: preview } : {}),
      },
      execution_time_ms: 0,
    };
  }

  /** Build a structured failed tool result for a blocked scheduled tool call. */
  private blockedToolResult(
    name: string,
    context: Parameters<AIChatQueryLoopDeps["executeTool"]>[2],
    reason: string
  ): ToolExecutionResult {
    return {
      tool_call_id: context.toolCallId ?? name,
      tool_name: name,
      success: false,
      result: { error: reason, blocked_by_scheduled_policy: true },
      execution_time_ms: 0,
    };
  }
}
