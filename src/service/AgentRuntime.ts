// src/service/AgentRuntime.ts
import { randomUUID } from "crypto";
import { getDefaultAgentTaskControlService, registerAgentTaskLabel } from "@/service/browserAgents/AgentTaskControlService";
import { log } from "@/modules/Logger";
import { SkillRegistry } from "@/config/skillsRegistry";
import type { SkillExecutionContext } from "@/entityTypes/skillTypes";
import { SkillExecutor } from "@/service/SkillExecutor";
import {
  UNTRUSTED_SOURCE_KIND_BY_TOOL,
  isSinkTool,
  isUntrustedSourceTool,
  resolveDefaultTaintForTool,
} from "@/config/untrustedToolPolicy";
import {
  AIChatTaintModule,
  extractIndicatorsFromText,
} from "@/modules/AIChatTaintModule";
import {
  isEnvelopeMeta,
  recordUntrustedToolResult,
} from "@/service/untrustedContent/UntrustedResultRecorder";
import type { UntrustedSourceKind } from "@/entityTypes/untrustedContentTypes";
import { AIChatQueryLoop } from "@/service/AIChatQueryLoop";
import { AIChatRequestBudgetService } from "@/service/AIChatRequestBudgetService";
import type { AIChatQueryLoopDeps } from "@/service/AIChatQueryLoop";
import type { AIChatQueryEventSink } from "@/service/AIChatQueryEvents";
import type { OpenAITool, ToolExecutionResult } from "@/api/aiChatApi";
import { AiChatApi } from "@/api/aiChatApi";
import type { OpenAIChatImage } from "@/api/aiChatApi";
import { AIChatGeneratedImageStorageService } from "@/service/AIChatGeneratedImageStorageService";
import {
  persistAgentImages,
  type AgentImageStorage,
} from "@/service/persistAgentImages";
import { AgentDefinitionModule } from "@/modules/AgentDefinitionModule";
import { AgentTaskModule } from "@/modules/AgentTaskModule";
import { ToolResultModule } from "@/modules/ToolResultModule";
import { ToolResultStorageService } from "@/service/toolResult/ToolResultStorageService";
import { getToolResultStorageRoot } from "@/service/toolResult/toolResultRoot";
import { AgentPromptBuilder } from "@/service/AgentPromptBuilder";
import { AgentOutputParser } from "@/service/AgentOutputParser";
import { AgentTranscriptService } from "@/service/AgentTranscriptService";
import { AgentToolPolicyService } from "@/service/AgentToolPolicyService";
import { isClaudeModelAlias } from "@/service/pluginCompat/ClaudeAgentFormatAdapter";
import {
  getClaudeAgentToolAlias,
  normalizeClaudeAgentToolName,
  translateClaudeAgentToolCall,
} from "@/service/pluginCompat/claudeAgentTools";
import {
  resolveToolCatalogMode,
  resolvePositiveIntEnv,
  TOOL_CATALOG_ENV,
} from "@/config/toolCatalogConfig";
import { ToolCatalogService } from "@/service/ToolCatalogService";
import { ToolPromptBudgetService } from "@/service/ToolPromptBudgetService";
import type {
  ToolCatalog,
  ToolCatalogModeDecision,
  ToolCatalogRuntimeContext,
} from "@/entityTypes/toolCatalogTypes";
import type { AIAutoDreamService } from "@/service/AIAutoDreamService";
import type { AIWorkspaceAutoDreamService } from "@/service/AIWorkspaceAutoDreamService";
import type {
  AgentDefinitionView,
  AgentResult,
  AgentTaskSnapshot,
  AgentWorkflowConstraints,
  RunAgentRequest,
} from "@/entityTypes/agentTypes";

function toOpenAITool(
  name: string,
  def: { description?: string; parameters?: Record<string, unknown> }
): OpenAITool {
  return {
    type: "function",
    function: {
      name,
      description: def.description,
      parameters: def.parameters,
    },
  };
}

function normalizeRuntimeDefinition(
  definition: AgentDefinitionView
): AgentDefinitionView {
  const normalizedTools = definition.allowedTools
    .map((name) => normalizeClaudeAgentToolName(name))
    .filter((name): name is string => typeof name === "string");
  const defaultModel =
    definition.defaultModel && isClaudeModelAlias(definition.defaultModel)
      ? undefined
      : definition.defaultModel;
  const normalized: AgentDefinitionView = {
    ...definition,
    allowedTools: Array.from(new Set(normalizedTools)),
  };
  if (defaultModel) {
    normalized.defaultModel = defaultModel;
  } else {
    delete normalized.defaultModel;
  }
  return normalized;
}

async function executeClaudeCompatibleTool(
  name: string,
  args: Record<string, unknown>,
  ctx: SkillExecutionContext,
  baseExecute: AIChatQueryLoopDeps["executeTool"]
): Promise<ToolExecutionResult> {
  const invocations = translateClaudeAgentToolCall(name, args);
  if (invocations.length === 0) {
    return {
      tool_call_id: ctx.toolCallId,
      tool_name: name,
      success: false,
      result: { error: `Claude tool "${name}" did not contain any edits.` },
      execution_time_ms: 0,
    };
  }
  if (invocations.length === 1) {
    const only = invocations[0];
    const result = await baseExecute(only.name, only.args, ctx);
    return result.tool_name === name ? result : { ...result, tool_name: name };
  }

  const edits: Record<string, unknown>[] = [];
  let executionTime = 0;
  for (const invocation of invocations) {
    const result = await baseExecute(invocation.name, invocation.args, ctx);
    executionTime += result.execution_time_ms;
    edits.push(result.result);
    if (!result.success || result.result.needsPermissionPrompt === true) {
      return {
        ...result,
        tool_name: name,
        success: false,
        result: { ...result.result, edits },
        execution_time_ms: executionTime,
      };
    }
  }
  return {
    tool_call_id: ctx.toolCallId,
    tool_name: name,
    success: true,
    result: { edits, summary: `Applied ${edits.length} edits.` },
    execution_time_ms: executionTime,
  };
}

/**
 * U23: every executed name a model-facing subagent call resolves to — the
 * model-facing name, its Claude-compat canonical name, and every expanded
 * invocation (e.g. MultiEdit -> N x file_edit). Classification must run on
 * this resolved set, never on the model-facing name alone.
 */
export function resolveSubagentExecutedNames(
  name: string,
  args: Record<string, unknown>
): string[] {
  const invocations = translateClaudeAgentToolCall(name, args);
  return [...new Set([name, ...invocations.map((invocation) => invocation.name)])];
}

/** First resolved sink name for a subagent call, or null when none resolves to a sink. */
export function findBlockedSubagentSink(
  name: string,
  args: Record<string, unknown>
): string | null {
  for (const resolved of resolveSubagentExecutedNames(name, args)) {
    if (isSinkTool(resolved)) return resolved;
  }
  return null;
}

/** First resolved untrusted-source name for a subagent call, or null. */
export function findSubagentSourceTool(
  name: string,
  args: Record<string, unknown>
): string | null {
  for (const resolved of resolveSubagentExecutedNames(name, args)) {
    if (isUntrustedSourceTool(resolved)) return resolved;
  }
  return null;
}

export interface AgentRuntimeDeps {
  /** Override the AI transport (used in tests). Defaults to AiChatApi. */
  streamChatCompletion?: AIChatQueryLoopDeps["streamChatCompletion"];
  /** Override tool execution (used in tests). Defaults to SkillExecutor. */
  executeTool?: AIChatQueryLoopDeps["executeTool"];
  /** Override skill lookup (used in tests). Defaults to SkillRegistry. */
  getSkillDefinition?: AIChatQueryLoopDeps["getSkillDefinition"];
  /** Inject an event sink for streaming (foreground only). */
  eventSink?: AIChatQueryEventSink;
  /**
   * F06: when true, the run's active-time deadline freezes (a blocking
   * user wait is in progress). Omit for the old wall-clock behavior.
   */
  /**
   * C-FR-09: conversation-scoped wait probe — the runtime passes its OWN
   * conversation id so a sibling's user wait never freezes this child's
   * active-time clock.
   */
  isUserWaiting?: (conversationId: string) => boolean;
  /** Optional. When provided, the runtime triggers auto-dream consolidation
   * after a completed task. Failures are logged and swallowed. */
  autoDreamService?: AIAutoDreamService;
  /** Optional. When provided, the runtime triggers workspace-scoped auto-dream
   * consolidation after a completed task. Runs independently of the user-memory
   * service. Failures are logged and swallowed. */
  workspaceAutoDreamService?: AIWorkspaceAutoDreamService;
  /** Optional. Persists generated images (e.g. a batch worker's edited
   * outputs) to disk so their file paths can be returned without carrying
   * bytes. Defaults to AIChatGeneratedImageStorageService when images are
   * present. */
  generatedImageStorage?: AgentImageStorage;
  /** Optional parent cancellation signal. Batch coordinators use this to
   * cancel every in-flight item when the user stops the outer tool job. */
  signal?: AbortSignal;
  /**
   * Optional preserved-output collaborators (T15b). When provided, the
   * sub-agent's {@link AIChatQueryLoop} externalizes oversized tool results
   * to artifacts, and the runtime issues inter-agent handoff grants at the
   * child terminal so the parent conversation can read them. When absent,
   * sub-agent tool results stay inline (legacy behavior).
   */
  toolResultModule?: ToolResultModule;
  toolResultStorage?: ToolResultStorageService;
}

/** Turn a loop failure into the text shown on the subagent result. */
function failureText(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name || "Agent task failed";
  }
  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }
  try {
    return JSON.stringify(error);
  } catch {
    return "Agent task failed";
  }
}

/**
 * Runs one specialist agent task by wrapping AIChatQueryLoop with an
 * agent-scoped tool policy gate and self-contained task packet prompts.
 * The loop is reused as-is; this class layers on persistence, policy,
 * prompt assembly, and output parsing.
 */
export class AgentRuntime {
  /**
   * T5 (audit FR-INT-004): live per-task abort controllers so a user cancel
   * can target EXACTLY one agent task — never the parent conversation run
   * and never a sibling task. Registered at loop start, removed at settle.
   */
  private readonly liveTaskAborts = new Map<string, AbortController>();
  private readonly policy = new AgentToolPolicyService();
  private readonly promptBuilder = new AgentPromptBuilder();
  private readonly outputParser = new AgentOutputParser();
  private readonly agentCatalogService = new ToolCatalogService();
  private readonly agentBudgetService = new ToolPromptBudgetService();
  private readonly defModule = new AgentDefinitionModule();
  private readonly taskModule = new AgentTaskModule();
  private readonly api = new AiChatApi();

  async runSync(
    request: RunAgentRequest,
    deps?: AgentRuntimeDeps
  ): Promise<AgentResult> {
    const storedDefinition = await this.defModule.getActiveById(
      request.agentId
    );
    if (!storedDefinition) {
      return this.fail(
        request,
        `Unknown or disabled agent: ${request.agentId}`
      );
    }
    const definition = normalizeRuntimeDefinition(storedDefinition);

    const agentTaskId = `agt-${randomUUID()}`;
    const agentConversationId = `agent-v2-${randomUUID()}`;
    // B02/M-FR-08: ONE task identity — the caller's user-visible control
    // record id (the batch card's row) owns the CONTROL SERVICE record,
    // so user pause/take-over/stop and this loop's gate address the same
    // record. Persistence keeps the internal agt id.
    const controlTaskId = request.controlTaskId ?? agentTaskId;
    // C-FR-05: the agent task joins the control service so user pause/
    // stop reaches the loop between tool calls (not only the runner).
    getDefaultAgentTaskControlService().register(controlTaskId, agentConversationId);
    // W06/M-FR-08: register the user-visible label so notices published
    // for sessions this agent owns NAME the task in the parent chat.
    registerAgentTaskLabel(controlTaskId, request.taskLabel ?? definition.name);
    const transcript = new AgentTranscriptService(this.taskModule);

    // Normalize constraints — AI-generated taskPackets may omit this object.
    const constraints: AgentWorkflowConstraints =
      request.taskPacket.constraints ?? {};

    // 1. Persist task + initial transcript.
    await this.taskModule.createTask({
      agentTaskId,
      workflowRunId: request.workflowRunId,
      parentTaskId: request.parentTaskId,
      parentConversationId: request.parentConversationId,
      agentConversationId,
      agentId: definition.id,
      agentVersion: definition.version,
      prompt: request.prompt,
      taskPacket: request.taskPacket,
    });

    const { systemMessage, userMessage, userMessageText } =
      this.promptBuilder.build({
        definition,
        packet: request.taskPacket,
        // Trusted runtime-only channel: artifacts ride into the prompt here
        // and nowhere else. createTask above persists the packet only, and
        // the transcript below records the text projection (no bytes).
        initialImageArtifacts: request.initialImageArtifacts,
      });
    await transcript.appendSystemText(agentTaskId, systemMessage.content);
    await this.taskModule.appendMessage({
      agentTaskId,
      role: "user",
      content: userMessageText,
    });

    await this.taskModule.setStatus(agentTaskId, "running", {
      startedAt: new Date(),
    });

    // U23: record the parent conversation's external-source lineage into the
    // child ledger BEFORE the subagent loop builds any context, so taint the
    // parent already carries is visible inside the child run.
    await this.seedChildTaintFromParent(
      request.parentConversationId,
      agentConversationId
    );

    // 2. Build filtered tools (agent allowlist ∩ registered skills).
    const allTools = await SkillRegistry.getAllToolFunctions();
    const exposedNames = this.policy.filterExposedToolNames({
      allowedTools: definition.allowedTools,
      availableToolNames: allTools
        .filter((t) => t.type === "function" && typeof t.name === "string")
        .map((t) => t.name),
      blockedTools: constraints.blockedTools,
      source: definition.source,
    });
    const exposedTools: OpenAITool[] = exposedNames.map((name) => {
      const alias = getClaudeAgentToolAlias(name);
      if (alias) {
        return toOpenAITool(alias.claudeName, {
          description: alias.description,
          parameters: alias.parameters,
        });
      }
      const def = allTools.find((t) => t.name === name);
      return toOpenAITool(name, {
        description: def?.description,
        parameters: def?.parameters,
      });
    });

    // Build a deferred tool catalog scoped to the agent's allowlist. The
    // catalog is constructed from the already-allowlisted exposedTools and the
    // runtime context carries allowedToolNames/blockedToolNames, so discovery
    // can never surface a blocked or non-allowlisted tool (AC-4). Agent tasks
    // are ephemeral, so discovered state is per-task (in-memory) — no
    // persistence. Small allowlists stay standard under auto mode (design §16).
    const agentToolCatalogContext = this.buildAgentToolCatalog({
      tools: exposedTools,
      conversationId: agentConversationId,
      userMessage: request.prompt,
      model: request.model ?? definition.defaultModel,
      allowedToolNames: new Set(exposedNames),
      blockedToolNames: new Set(constraints.blockedTools ?? []),
    });

    // 3. Injected executeTool enforces the agent allowlist at runtime.
    const baseExecute =
      deps?.executeTool ??
      ((name: string, args, ctx) => SkillExecutor.execute(name, args, ctx));
    const getSkill =
      deps?.getSkillDefinition ??
      ((name: string) => {
        const alias = getClaudeAgentToolAlias(name);
        const resolved = alias?.aifetchlyName ?? name;
        return SkillRegistry.getSkill(resolved) ?? undefined;
      });

    let executedToolCalls = 0;
    const policyCheckedExecute: AIChatQueryLoopDeps["executeTool"] = async (
      name,
      args,
      ctx
    ) => {
      const startedAt = Date.now();
      const toolCallCap = definition.maxToolCalls;
      if (
        typeof toolCallCap === "number" &&
        toolCallCap > 0 &&
        executedToolCalls >= toolCallCap
      ) {
        const message = `Agent ${definition.id} exceeded max tool calls (${toolCallCap}).`;
        await transcript.recordToolCall({
          agentTaskId,
          toolCallId: ctx.toolCallId,
          toolName: name,
          argumentsSummary: args,
          status: "blocked",
          errorMessage: message,
          durationMs: Date.now() - startedAt,
        });
        throw new Error(message);
      }

      const decision = this.policy.checkToolCall({
        definition,
        toolName: name,
        executionMode: request.executionMode,
        allowInteractivePermissionPrompts:
          constraints.allowInteractivePermissionPrompts ?? true,
        blockedTools: constraints.blockedTools,
      });
      if (!decision.allowed) {
        await transcript.recordToolCall({
          agentTaskId,
          toolCallId: ctx.toolCallId,
          toolName: name,
          argumentsSummary: args,
          status: "blocked",
          errorMessage: decision.reason,
          durationMs: Date.now() - startedAt,
        });
        return {
          tool_call_id: ctx.toolCallId,
          tool_name: name,
          success: false,
          result: { agentPolicyBlocked: true, reason: decision.reason },
          execution_time_ms: Date.now() - startedAt,
        };
      }
      // UCS-13/§10.3 hardening (review finding): subagent runs execute under
      // a SEPARATE conversation with no taint ledger, provenance checks, or
      // per-run caps — a steered agent could otherwise delegate side effects
      // to a subagent to bypass the parent's gate. Sink tools are therefore
      // denied in subagent runtimes outright; the parent loop performs every
      // side effect through its own gated seam.
      // U23: classification runs on the RESOLVED boundary — the model-facing
      // name, its Claude-compat canonical name, and every expanded invocation
      // (MultiEdit -> file_edit x N) — so an alias cannot smuggle a sink past
      // the deny, and a multi-invocation expansion is refused before ANY of
      // its parts execute.
      const blockedSink = findBlockedSubagentSink(name, args);
      if (blockedSink) {
        const reason =
          `Side-effect tools are not available inside subagents (resolved tool: ${blockedSink}). ` +
          "Perform this action in the main conversation.";
        await transcript.recordToolCall({
          agentTaskId,
          toolCallId: ctx.toolCallId,
          toolName: name,
          argumentsSummary: args,
          status: "blocked",
          errorMessage: reason,
          durationMs: Date.now() - startedAt,
        });
        return {
          tool_call_id: ctx.toolCallId,
          tool_name: name,
          success: false,
          result: { agentPolicyBlocked: true, reason },
          execution_time_ms: Date.now() - startedAt,
        };
      }
      executedToolCalls += 1;
      // C-FR-05: the per-task control gate is honored before EVERY tool
      // call — pause (user_paused) blocks at this safe point; cancel
      // fails the call immediately so the loop wraps up.
      const controlRecord = getDefaultAgentTaskControlService().get(controlTaskId);
      if (controlRecord) {
        if (controlRecord.state === "cancelled") {
          throw new Error("task_cancelled");
        }
        if (controlRecord.state === "paused" || controlRecord.state === "interrupted") {
          return {
            tool_call_id: ctx.toolCallId,
            tool_name: name,
            success: false,
            result: {
              agentTaskPaused: true,
              state: controlRecord.state,
              reason: `the task is ${controlRecord.state} by the user — the agent stops making progress until resumed`,
            },
            execution_time_ms: Date.now() - startedAt,
          };
        }
      }
      // N03/C-FR-06: a response generated BEFORE a pause+resume must not
      // execute its pre-pause tool calls after the gate reopened — the
      // resume generation captured at the round top is compared here, and
      // stale calls are held (same discard rule as the runner).
      if (
        typeof generationBeforeModel === "number" &&
        getDefaultAgentTaskControlService().getResumeGeneration(controlTaskId) >
          generationBeforeModel
      ) {
        return {
          tool_call_id: ctx.toolCallId,
          tool_name: name,
          success: false,
          result: {
            agentTaskPaused: true,
            reason:
              "tool call predates a user pause/resume — held and discarded",
          },
          execution_time_ms: Date.now() - startedAt,
        };
      }
      const res = await executeClaudeCompatibleTool(
        name,
        args,
        ctx,
        baseExecute
      );

      // Headless agents have no UI to surface SkillExecutor's interactive
      // permission prompt, and the v1 runtime has no pause/resume path for
      // them — letting the prompt result through makes AIChatQueryLoop return
      // paused_for_permission, which fails the whole task (see the loop result
      // handling below). Rewrite the prompt into an explicit denied result so
      // the loop feeds the failure back to the agent's model, which can adapt
      // (switch tools or report the permission gap) instead of dying. This is
      // the headless semantics AgentToolPolicyService.checkToolCall documents:
      // "the runtime surfaces [the permission prompt] as a blocked tool result
      // in headless mode". Agents stay limited to tools the user has already
      // granted (persistent Token grants or session grants) — we never bypass
      // the permission system itself.
      const rawResult = res.result as Record<string, unknown> | undefined;
      if (rawResult?.needsPermissionPrompt === true) {
        const category =
          typeof rawResult.permissionCategory === "string"
            ? rawResult.permissionCategory
            : "unknown";
        const message =
          `Permission for tool "${name}" (category: ${category}) has not been ` +
          "granted, and headless agent tasks cannot show a permission prompt. " +
          "Do not retry this tool call within this task. The user can grant " +
          "the permission by calling the tool once in the main chat and " +
          "approving the prompt, then re-run the task.";
        await transcript.recordToolCall({
          agentTaskId,
          toolCallId: ctx.toolCallId,
          toolName: name,
          argumentsSummary: args,
          status: "blocked",
          errorMessage: message,
          durationMs: Date.now() - startedAt,
        });
        return {
          tool_call_id: ctx.toolCallId,
          tool_name: name,
          success: false,
          result: { agentPermissionDenied: true, error: message },
          execution_time_ms: Date.now() - startedAt,
        };
      }

      const summary = res.result.summary;
      await transcript.recordToolCall({
        agentTaskId,
        toolCallId: ctx.toolCallId,
        toolName: name,
        argumentsSummary: args,
        status: res.success ? "completed" : "failed",
        resultSummary:
          typeof summary === "string"
            ? summary
            : JSON.stringify(res.result).slice(0, 200),
        errorMessage: res.success ? undefined : "tool execution failed",
        durationMs: res.execution_time_ms,
      });
      await this.taskModule.incrementToolCalls(agentTaskId);
      // U23: a successful resolved-source read inside the subagent records
      // lineage into the child ledger (shared recorder, which also decorates
      // the result) and preserves it into the PARENT ledger, so external
      // content the subagent fetched still taints the parent conversation.
      if (res.success) {
        await this.recordSubagentSourceLineage(
          name,
          args,
          res,
          definition.id,
          agentConversationId,
          request.parentConversationId
        );
      }
      return res;
    };

    // 4. Build the loop with injected deps.
    const streamChat =
      deps?.streamChatCompletion ??
      ((req, onChunk, options) =>
        this.api.openAIChatCompletionStream(req, onChunk, options));

    // Preserved-output collaborators (T15b). Resolve once per run so the
    // sub-agent's loop externalizes oversized tool results the same way the
    // main chat loop does. When absent, sub-agent results stay inline.
    const toolResultModule = deps?.toolResultModule;
    const toolResultStorage =
      deps?.toolResultStorage ??
      (toolResultModule
        ? new ToolResultStorageService({ root: getToolResultStorageRoot() })
        : undefined);
    // Collect the outputIds the child externalized so the terminal can issue
    // handoff grants to the parent conversation. Parsed from the persisted
    // receipt content the loop hands to `saveToolResultReceipt`.
    const externalizedOutputIds: string[] = [];

    const loop = new AIChatQueryLoop({
      streamChatCompletion: streamChat,
      // Stage B §5.1: native provider iteration when the runtime did not
      // inject a custom callback seam.
      ...(deps?.streamChatCompletion
        ? {}
        : {
            streamEvents: (req: unknown, options: unknown) =>
              this.api.openAIChatCompletionStreamEvents(
                req as Parameters<
                  AiChatApi["openAIChatCompletionStreamEvents"]
                >[0],
                options as Parameters<
                  AiChatApi["openAIChatCompletionStreamEvents"]
                >[1]
              ),
          }),
      executeTool: policyCheckedExecute,
      getSkillDefinition: getSkill,
      // §8.5 mandatory preflight for isolated subagent consumers (FR-04/FR-08).
      // Subagent history is never implicitly parent history; the budget guard
      // still bounds every dispatch within the agent's own conversation.
      requestBudgetService: new AIChatRequestBudgetService(),
      // T15b: externalize oversized sub-agent tool results so the parent can
      // be granted read access instead of receiving the bulk body inline.
      ...(toolResultModule && toolResultStorage
        ? {
            toolResultModule,
            toolResultStorage,
            saveToolResultReceipt: async (input: {
              content: string;
            }): Promise<void> => {
              // The content is JSON.stringify(receipt); parse out the
              // outputIds so the terminal can grant access to each.
              try {
                const receipt = JSON.parse(input.content) as {
                  outputs?: Array<{ outputId?: string }>;
                };
                for (const ref of receipt.outputs ?? []) {
                  if (typeof ref.outputId === "string") {
                    externalizedOutputIds.push(ref.outputId);
                  }
                }
              } catch {
                // Swallow: a malformed receipt must not break the turn. The
                // grant step is best-effort; a missed grant simply means the
                // parent re-runs the tool, not a crash.
              }
            },
          }
        : {}),
    });

    // 5. Run with abort controller + runtime timeout.
    const abortController = new AbortController();
    this.liveTaskAborts.set(agentTaskId, abortController);
    const abortFromParent = (): void => abortController.abort();
    if (deps?.signal?.aborted) {
      abortController.abort();
    } else {
      deps?.signal?.addEventListener("abort", abortFromParent, { once: true });
    }
    // F06: the runtime deadline is ACTIVE-TIME — user waits (blocking
    // handoff/credential dialogs) freeze the budget instead of aborting
    // a healthy wait at the wall-clock cap (D-21/C-FR-09).
    let activeRuntimeMs = 0;
    const deadlineTickMs = 1_000;
    const timer = setInterval(() => {
      if (abortController.signal.aborted) {
        clearInterval(timer);
        return;
      }
      if (deps?.isUserWaiting?.(agentConversationId)) {
        return;
      }
      activeRuntimeMs += deadlineTickMs;
      if (activeRuntimeMs >= definition.maxRuntimeMs) {
        clearInterval(timer);
        abortController.abort();
      }
    }, deadlineTickMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }

    let finalText = "";
    let capturedImages: OpenAIChatImage[] | undefined;
    const sink: AIChatQueryEventSink = deps?.eventSink ?? {
      emit: () => {
        // no-op sink for headless runs
      },
    };

    // N03: the resume generation at the current model round — the per-tool
    // gate compares it so pre-pause tool calls never execute.
    let generationBeforeModel: number | undefined = undefined;
    // C03/C-FR-07: the transcript's resume-note delivery cursor — each
    // generation's note is delivered to the outer model turn exactly
    // once, independent of the runner's decision consume.
    let resumeNotesDeliveredThroughGeneration = 0;
    try {
      const loopInput = {
        conversationId: agentConversationId,
        // B11/M-FR-07: sub-agent identity + the ROOT conversation. Browser
        // N01/M-FR-08: sessions started by the agent record the CONTROL
        // task id (the batch row) — the same identity the control record,
        // notices, handoff waits, and cleanup share. Persistence keeps the
        // internal agt id.
        ownerAgentId: controlTaskId,
        rootConversationId: request.parentConversationId ?? undefined,
        assistantMessageId: `agent-assistant-${agentTaskId}`,
        messages: [systemMessage, userMessage],
        request: {
          message: request.prompt,
          model: request.model ?? definition.defaultModel,
          conversationId: agentConversationId,
          mode: "chat" as const,
        },
        openAITools: exposedTools,
        abortController,
        eventSink: sink,
        startRound: 0,
        isActiveTurn: () => true,
        // W07/C-FR-05/06: the per-task control gate is consulted BEFORE
        // every model request — a pause issued before the request is sent
        // never sends it (no tokens spent while paused), and a stop ends
        // the turn cancelled. The gate check is non-blocking: a response
        // already in flight finishes, but its tool calls hit the paused
        // branch in policyCheckedExecute below (held as a set).
        onBeforeModelRound: async () => {
          const record = getDefaultAgentTaskControlService().get(controlTaskId);
          // N03: snapshot the resume generation at the round top — the
          // per-tool gate compares it to discard pre-pause calls.
          generationBeforeModel = getDefaultAgentTaskControlService()
            .getResumeGeneration(controlTaskId);
          // C03/C-FR-07: a resume that landed DURING a tool call never
          // reached onPauseWait (the loop was inside the tool, not at a
          // round top) — deliver each undelivered generation's note into
          // the transcript HERE, awaited so the model request reads it.
          const currentGeneration = generationBeforeModel;
          if (currentGeneration > resumeNotesDeliveredThroughGeneration) {
            const note = getDefaultAgentTaskControlService()
              .peekResumeInstructionsSince(
                controlTaskId,
                resumeNotesDeliveredThroughGeneration
              );
            resumeNotesDeliveredThroughGeneration = Math.max(
              resumeNotesDeliveredThroughGeneration,
              note?.latestGeneration ?? currentGeneration
            );
            await transcript.appendSystemText(
              agentTaskId,
              `[resume ${new Date().toISOString()}] the user controlled the browser; observe before acting.` +
                (note?.text ? ` user instructions: ${note.text}` : "")
            );
          }
          if (!record) {
            return "ok";
          }
          if (record.state === "cancelled") {
            return "cancel";
          }
          if (record.state === "paused" || record.state === "interrupted") {
            return "pause";
          }
          return "ok";
        },
        // R01/C-FR-04: a pause BLOCKS IN THE LOOP on the control gate —
        // the sub-agent job stays alive and resumes safe work when the
        // user resumes (held pre-pause tool calls were already gated per
        // call; the gate recheck at the round top discards stale state).
        // A rejection (cancelled/interrupted) ends the turn as before.
        onPauseWait: async (signal: AbortSignal) => {
          const gate = getDefaultAgentTaskControlService().getGate(controlTaskId);
          // R01/C-FR-07: the RESUME NOTE persists in the ACTUAL agent
          // transcript — gate reopened means the user controlled the
          // browser; the model must observe first. The user's
          // instructions ride the transcript entry (and are consumed by
          // the runner through the control record).
          await gate.waitUntilOpen(signal);
          // B03/C-FR-07 + C03: the transcript delivery is PER GENERATION
          // with its own cursor — the runner's decision consume no longer
          // steals the text from the live outer model turn, and a second
          // pause-wait exit never replays an already-delivered note.
          const note = getDefaultAgentTaskControlService()
            .peekResumeInstructionsSince(
              controlTaskId,
              resumeNotesDeliveredThroughGeneration
            );
          resumeNotesDeliveredThroughGeneration = Math.max(
            resumeNotesDeliveredThroughGeneration,
            note?.latestGeneration ??
              getDefaultAgentTaskControlService().getResumeGeneration(
                controlTaskId
              )
          );
          await transcript.appendSystemText(
            agentTaskId,
            `[resume ${new Date().toISOString()}] the user controlled the browser; observe before acting.` +
              (note?.text ? ` user instructions: ${note.text}` : "")
          );
        },
        // Retry transient content failures instantly. Agents run under a tight
        // maxRuntimeMs deadline (the abort timer above); spending that budget
        // on exponential backoff sleeps can starve actual work. The agent's
        // own abort signal still bounds total runtime regardless.
        transientRetryConfig: { baseDelayMs: 0 },
        toolCatalog: agentToolCatalogContext.toolCatalog,
        toolCatalogModeDecision:
          agentToolCatalogContext.toolCatalogModeDecision,
      };
      const result = await loop.run(loopInput);

      if (result.type === "completed") {
        finalText = result.fullContent;
        capturedImages = result.images;
      } else if (result.type === "cancelled") {
        finalText = result.partialContent;
        // W07/C-FR-05/R01: a gate-reported PAUSE is not a user cancel —
        // the task is blocked until resume. With the loop-level pause
        // wait (onPauseWait) this branch only fires when the wait was
        // REJECTED by an expiry/interruption; the persisted status stays
        // waiting_user WITHOUT finishedAt (the task is not finished —
        // a resume can still advance it).
        if (result.agentTaskPaused) {
          // N03/C-FR-09: an EXPIRED pause (interrupted) is a terminal
          // state — persisted honestly, never a resumable waiting_user.
          if (result.agentTaskInterrupted) {
            await this.taskModule.setStatus(agentTaskId, "failed", {
              finishedAt: new Date(),
              errorMessage: "the pause expired before the task could resume",
            });
            return this.buildResult(
              agentTaskId,
              definition,
              "failed",
              finalText,
              "the pause expired before the task could resume",
              controlTaskId
            );
          }
          await this.taskModule.setStatus(agentTaskId, "waiting_user", {});
          return this.buildResult(
            agentTaskId,
            definition,
            "blocked",
            finalText,
            "the task is paused by the user — no progress until resumed",
            controlTaskId
          );
        }
        await this.taskModule.setStatus(agentTaskId, "cancelled", {
          finishedAt: new Date(),
        });
        return this.buildResult(
          agentTaskId,
          definition,
          "cancelled",
          finalText,
          undefined,
          controlTaskId
        );
      } else if (result.type === "failed") {
        finalText = result.partialContent;
        const failedMessage = failureText(result.error);
        await this.taskModule.setStatus(agentTaskId, "failed", {
          finishedAt: new Date(),
          errorMessage: failedMessage,
        });
        return this.buildResult(
          agentTaskId,
          definition,
          "failed",
          finalText,
          failedMessage,
          controlTaskId
        );
      } else {
        // paused_for_permission / paused_for_plan_question fallback. The
        // permission case is normally intercepted in policyCheckedExecute
        // above (rewritten as a denied tool result so the loop continues);
        // reaching this branch means a prompt slipped through another path —
        // surface an actionable message instead of an opaque v1 note.
        const msg =
          result.type === "paused_for_permission"
            ? `Agent task paused for permission on tool "${result.pending.toolName}" — headless agent tasks cannot show permission prompts. Grant the tool permission in the main chat (run it once and approve) or in settings, then re-run this task.`
            : "Agent task paused for plan question (not supported in headless agent runtime).";
        await this.taskModule.setStatus(agentTaskId, "failed", {
          finishedAt: new Date(),
          errorMessage: msg,
        });
        return this.buildResult(
          agentTaskId,
          definition,
          "failed",
          finalText,
          msg,
          controlTaskId
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.taskModule.setStatus(agentTaskId, "failed", {
        finishedAt: new Date(),
        errorMessage: msg,
      });
      return this.buildResult(
        agentTaskId,
        definition,
        "failed",
        finalText,
        msg,
        controlTaskId
      );
    } finally {
      clearInterval(timer);
      deps?.signal?.removeEventListener("abort", abortFromParent);
      // Review fix: release the live-controller registration on EVERY exit
      // path (a thrown loop.run previously leaked the entry, and a later
      // cancelTask would abort the dead controller and report success).
      this.liveTaskAborts.delete(agentTaskId);
    }

    // 6. Parse output.
    await transcript.appendAssistantText(agentTaskId, finalText);

    // Caller-supplied narrower schema takes precedence over the agent default.
    // (Fixes a bug where outputSchemaOverride was plumbed through RunAgentRequest
    // but silently ignored here — callers could not actually narrow the schema.)
    const effectiveSchema =
      (request.outputSchemaOverride as { required?: string[] } | undefined) ??
      (definition.outputSchema as { required?: string[] });
    const parseResult = this.outputParser.parse(finalText, effectiveSchema);

    // Trust boundary: validate LLM-generated values before persistence.
    // sourceUrls must be http(s) URLs (PRD §14.4 + SSRF defense for later
    // milestones that may resolve them). confidence must be a finite number.
    const extractSourceUrls = (obj: Record<string, unknown>): string[] => {
      const raw = Array.isArray(obj.sourceUrls)
        ? (obj.sourceUrls as unknown[])
        : [];
      return raw.filter((u): u is string => {
        if (typeof u !== "string") return false;
        try {
          const parsed = new URL(u);
          return parsed.protocol === "http:" || parsed.protocol === "https:";
        } catch {
          return false;
        }
      });
    };
    const extractConfidence = (
      obj: Record<string, unknown>
    ): number | undefined => {
      const v = obj.confidence;
      return typeof v === "number" && Number.isFinite(v) ? v : undefined;
    };

    let outputObj: Record<string, unknown>;
    let sourceUrls: string[];
    let confidence: number | undefined;
    let parseWarning: string | undefined;

    if (parseResult.ok) {
      outputObj = parseResult.output;
      sourceUrls = extractSourceUrls(outputObj);
      confidence = extractConfidence(outputObj);
    } else {
      // Lenient fallback: the agent finished its loop but its final text
      // wasn't valid JSON matching the schema (a common failure when a model
      // hits an "I can't complete this" state and writes a prose summary
      // instead). Salvage the work as a low-confidence partial result rather
      // than failing the whole task — callers already handle low confidence,
      // and the agent's research is often still useful in the text body.
      parseWarning = parseResult.error;
      const base = parseResult.partial ?? {};
      const fallbackSummary =
        typeof base.businessSummary === "string" &&
        base.businessSummary.trim().length > 0
          ? base.businessSummary
          : finalText.trim().slice(0, 4000);
      outputObj = {
        ...base,
        businessSummary: fallbackSummary,
        sourceUrls: Array.isArray(base.sourceUrls) ? base.sourceUrls : [],
        confidence:
          typeof base.confidence === "number" &&
          Number.isFinite(base.confidence)
            ? base.confidence
            : 0,
      };
      sourceUrls = extractSourceUrls(outputObj);
      confidence = extractConfidence(outputObj) ?? 0;
    }

    // Persist any edited/generated images the sub-agent's loop produced
    // (e.g. a batch worker's attach_local_images edits) to local storage and
    // derive their on-disk paths + descriptors. Bytes are never carried on
    // AgentResult (PRD non-goal 8). Failure is swallowed by persistAgentImages
    // so a storage hiccup never fails an otherwise-successful task.
    //
    // The default AIChatGeneratedImageStorageService reads Electron's
    // app.getPath("userData") at construction, so it is constructed LAZILY —
    // only when there are images to persist. This keeps image-less runs (incl.
    // tests without an Electron `app`) from touching Electron at all.
    let outputFilePaths: string[] | undefined;
    let outputImages: OpenAIChatImage[] | undefined;
    let storageWarning: string | undefined;
    if (capturedImages && capturedImages.length > 0) {
      const persisted = await persistAgentImages({
        images: capturedImages,
        conversationId: agentConversationId,
        messageId: `agent-assistant-${agentTaskId}`,
        storage:
          deps?.generatedImageStorage ??
          new AIChatGeneratedImageStorageService(),
      });
      outputFilePaths = persisted.outputFilePaths;
      outputImages = persisted.outputImages;
      storageWarning = persisted.storageWarning;
    }

    const result: AgentResult = {
      agentTaskId,
      // N01/M-FR-08: the caller's control identity rides the completed
      // result (the collector validates cleanup against it).
      ...(request.controlTaskId ? { controlTaskId: request.controlTaskId } : {}),
      agentId: definition.id,
      agentVersion: definition.version,
      status: "completed",
      output: outputObj,
      text: finalText,
      toolCallsCount: 0,
      sourceUrls,
      confidence,
      ...(parseWarning ? { parseWarning } : {}),
      ...(outputFilePaths ? { outputFilePaths } : {}),
      ...(outputImages ? { outputImages } : {}),
      ...(storageWarning ? { storageWarning } : {}),
    };

    // T15b/R07/M-FR-02: issue inter-agent handoff grants BEFORE the
    // result is persisted, and surface ONLY the receipts whose grant
    // actually landed — a receipt without access is OUTPUT_NOT_AVAILABLE
    // for the parent, so it is dropped here instead of advertised. The
    // grant presents the SAME identity the artifacts were STORED under:
    // the loop's tool results record ownerAgentId = controlTaskId (the
    // batch row / browser control identity), so the grant must present
    // controlTaskId — presenting the generated agent task id refused
    // every grant while the receipts still advertised the outputs.
    // T15b/R07/M-FR-02: WITHOUT a parent conversation no grant is
    // intended — the receipts surface unchanged for observability (the
    // owner conversation can read its own outputs). WITH a parent, only
    // receipts whose grant actually LANDED surface: the grant presents
    // the SAME identity the artifacts were STORED under (ownerAgentId =
    // controlTaskId, matching the loop's tool-result records), so a
    // failed grant drops the receipt instead of advertising an output
    // the parent cannot read (OUTPUT_NOT_AVAILABLE).
    const grantedOutputIds: string[] = [];
    if (
      externalizedOutputIds.length > 0 &&
      request.parentConversationId &&
      toolResultModule
    ) {
      const seen = new Set<string>();
      for (const outputId of externalizedOutputIds) {
        if (seen.has(outputId)) {
          continue;
        }
        seen.add(outputId);
        try {
          const grant = await toolResultModule.grantAccess({
            outputId,
            ownerProfileId: "default",
            ownerConversationId: agentConversationId,
            // M-FR-02: the artifacts are STORED under controlTaskId —
            // authorizeAccess compares this presented identity against
            // the stored owner.
            ownerAgentId: controlTaskId,
            granteeConversationId: request.parentConversationId,
            granteeAgentId: request.parentAgentId ?? "",
            grantReason: "child-agent-handoff",
          });
          if (grant.granted) {
            grantedOutputIds.push(outputId);
          } else {
            console.warn(
              `[agent-runtime] handoff grant failed for ${outputId}: ${grant.code ?? "unknown"}`
            );
          }
        } catch (grantErr) {
          console.error(
            `[agent-runtime] handoff grant threw for ${outputId}:`,
            grantErr
          );
        }
      }
      result.outputIds = grantedOutputIds;
    } else if (externalizedOutputIds.length > 0) {
      result.outputIds = externalizedOutputIds;
    }
    await this.taskModule.saveResult(agentTaskId, result);
    await this.taskModule.setStatus(agentTaskId, "completed", {
      finishedAt: new Date(),
    });
    const snap = await this.taskModule.getSnapshot(agentTaskId);
    result.toolCallsCount = snap?.toolCallsCount ?? 0;
    if (deps?.autoDreamService) {
      deps.autoDreamService
        .evaluateAfterAgentTask({
          agentTaskId,
          reason: "agent_task_completed",
          model: request.model ?? definition.defaultModel,
        })
        .catch((err) =>
          log.error("[ai-auto-dream] agent trigger failed:", err)
        );
    }
    if (deps?.workspaceAutoDreamService) {
      deps.workspaceAutoDreamService
        .evaluateAfterAgentTask({
          agentTaskId,
          reason: "agent_task_completed",
          model: request.model ?? definition.defaultModel,
        })
        .catch((err) =>
          log.error("[workspace-auto-dream] agent trigger failed:", err)
        );
    }
    return result;
  }

  /**
   * U23: replay the parent conversation's taint lineage (trusted entities +
   * untrusted sources) into the child ledger before the subagent loop runs.
   * Best-effort by design: sink denial at the resolved boundary does not
   * depend on this seeding, and a ledger read failure must not kill the task.
   */
  private async seedChildTaintFromParent(
    parentConversationId: string | undefined,
    childConversationId: string
  ): Promise<void> {
    if (!parentConversationId) return;
    try {
      const module = new AIChatTaintModule();
      const snapshot = await module.getSnapshot(parentConversationId);
      if (snapshot.taintLevel === "none" && snapshot.sources.length === 0) {
        return;
      }
      await module.recordTrustedEntities(
        childConversationId,
        snapshot.trustedIndicators
      );
      for (const source of snapshot.sources) {
        await module.recordUntrustedSource(childConversationId, {
          toolName: source.toolName,
          sourceKind: source.sourceKind,
          origin: source.origin,
          level: source.level,
          injectionDetected: source.injectionDetected,
          injectionCategory: source.injectionCategory,
          indicators: source.indicators,
        });
      }
    } catch (err) {
      console.warn(
        "[agent-runtime] parent taint seeding failed:",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  /**
   * U23: after a successful resolved-source execution inside a subagent,
   * record the shared-recorder lineage into the child ledger and preserve the
   * same source event into the parent ledger (without re-decorating the
   * result the child model already received).
   */
  private async recordSubagentSourceLineage(
    modelName: string,
    args: Record<string, unknown>,
    res: ToolExecutionResult,
    agentId: string,
    childConversationId: string,
    parentConversationId: string | undefined
  ): Promise<void> {
    try {
      const sourceTool = findSubagentSourceTool(modelName, args);
      if (!sourceTool) return;
      await recordUntrustedToolResult(sourceTool, args, res, {
        conversationId: childConversationId,
      });
      if (!parentConversationId) return;
      const payload = res.result as Record<string, unknown> | undefined;
      const envelope =
        payload && isEnvelopeMeta(payload.envelope)
          ? payload.envelope
          : undefined;
      const level: "low" | "high" =
        envelope?.taint_level ?? resolveDefaultTaintForTool(sourceTool, args);
      const sourceKind: UntrustedSourceKind =
        UNTRUSTED_SOURCE_KIND_BY_TOOL[sourceTool] ??
        (sourceTool.startsWith("mcp_") ? "mcp_tool" : "web_page");
      await new AIChatTaintModule().recordUntrustedSource(
        parentConversationId,
        {
          toolName: sourceTool,
          sourceKind,
          // Parent attribution: the record exists because the SUBAGENT read
          // it, so the origin names the subagent even though the envelope
          // carries the ultimate external origin.
          origin: `subagent:${agentId}`,
          level,
          injectionDetected: envelope?.injection_detected ?? false,
          injectionCategory: envelope?.injection_category,
          indicators: extractIndicatorsFromText(
            JSON.stringify(payload ?? {})
          ),
        }
      );
    } catch (err) {
      console.warn(
        "[agent-runtime] subagent source lineage recording failed:",
        err instanceof Error ? err.message : String(err)
      );
    }
  }

  async getTask(agentTaskId: string): Promise<AgentTaskSnapshot | null> {
    return this.taskModule.getSnapshot(agentTaskId);
  }

  /**
   * Build a deferred tool catalog scoped to the agent's allowlist (AC-4).
   * The catalog is constructed from the already-allowlisted tool set, and the
   * runtime context carries allowedToolNames/blockedToolNames as defense in
   * depth so discovery can never surface a blocked tool. Returns empty when
   * the flag is off, the catalog build throws, or auto mode stays standard
   * (small allowlists).
   */
  private buildAgentToolCatalog(input: {
    readonly tools: readonly OpenAITool[];
    readonly conversationId: string;
    readonly userMessage: string;
    readonly model?: string;
    readonly allowedToolNames: ReadonlySet<string>;
    readonly blockedToolNames: ReadonlySet<string>;
  }): {
    toolCatalog?: ToolCatalog;
    toolCatalogModeDecision?: ToolCatalogModeDecision;
  } {
    const mode = resolveToolCatalogMode(process.env[TOOL_CATALOG_ENV.mode]);
    if (mode.mode === "off") return {};

    const context: ToolCatalogRuntimeContext = {
      conversationId: input.conversationId,
      model: input.model,
      isPlanMode: false,
      autoPlanEnabled: false,
      currentUserMessage: input.userMessage,
      uploadedFileTypes: [],
      allowedToolNames: input.allowedToolNames,
      blockedToolNames: input.blockedToolNames,
    };

    let catalog: ToolCatalog;
    try {
      catalog = this.agentCatalogService.buildFromOpenAITools({
        tools: input.tools,
        context,
      });
    } catch (err) {
      console.warn(
        `[agent-runtime] catalog build failed, using standard mode:`,
        err
      );
      return {};
    }

    const thresholdPercent = resolvePositiveIntEnv(
      process.env[TOOL_CATALOG_ENV.thresholdPercent]
    );
    const decision = this.agentBudgetService.resolveMode({
      configuredMode: mode.mode,
      deferredEstimatedTokens: catalog.deferredEstimatedTokens,
      thresholdPercent,
    });
    if (decision.mode === "standard") return {};

    return { toolCatalog: catalog, toolCatalogModeDecision: decision };
  }

  private async fail(
    request: RunAgentRequest,
    message: string
  ): Promise<AgentResult> {
    return {
      agentTaskId: `agt-failed-${randomUUID()}`,
      agentId: request.agentId,
      agentVersion: 0,
      status: "failed",
      toolCallsCount: 0,
      sourceUrls: [],
      errorMessage: message,
    };
  }

  /**
   * T5 (audit FR-INT-004): cancel exactly one agent task. A live task is
   * aborted through its own controller (the loop then reports `cancelled`,
   * which the run flow persists with its partial transcript). A task that is
   * not live (queued/recovering rows, restart leftovers) transitions to
   * cancelled directly when non-terminal. Returns false for unknown or
   * already-terminal tasks.
   */
  async cancelTask(agentTaskId: string): Promise<boolean> {
    if (!agentTaskId) return false;
    const live = this.liveTaskAborts.get(agentTaskId);
    if (live) {
      live.abort();
      return true;
    }
    try {
      const snapshot = await this.taskModule.getSnapshot(agentTaskId);
      if (!snapshot) return false;
      if (
        snapshot.status === "completed" ||
        snapshot.status === "failed" ||
        snapshot.status === "cancelled" ||
        snapshot.status === "timeout"
      ) {
        return false;
      }
      await this.taskModule.setStatus(agentTaskId, "cancelled", {
        finishedAt: new Date(),
      });
      return true;
    } catch {
      return false;
    }
  }

  private buildResult(
    agentTaskId: string,
    definition: AgentDefinitionView,
    status: AgentResult["status"],
    text: string,
    errorMessage?: string,
    controlTaskId?: string
  ): AgentResult {
    return {
      agentTaskId,
      // N01/M-FR-08: the caller's control identity rides every result.
      ...(controlTaskId ? { controlTaskId } : {}),
      agentId: definition.id,
      agentVersion: definition.version,
      status,
      text,
      toolCallsCount: 0,
      sourceUrls: [],
      errorMessage,
    };
  }
}
