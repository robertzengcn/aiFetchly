import { BaseModule } from "./baseModule";
import { AiMessageTaskModel } from "@/model/AiMessageTask.model";
import { AiMessageTaskEntity } from "@/entity/AiMessageTask.entity";
import { AIChatV2Module } from "@/modules/AIChatV2Module";
import {
  AI_MESSAGE_TASK_DEFAULTS,
  type CreateAiMessageTaskRequest,
  type UpdateAiMessageTaskRequest,
  type UpdateAiMessageTaskResult,
} from "@/entityTypes/aiMessageTaskTypes";
import {
  bindApprovedWorkspace,
  clearApprovedWorkspace,
} from "@/service/AiMessageTaskWorkspace";
import {
  buildOptInRecord,
  validateOptInRequest,
} from "@/service/untrustedContent/ScheduledLoopOptInService";

export class AiMessageTaskModule extends BaseModule {
  private model: AiMessageTaskModel;

  constructor() {
    super();
    this.model = new AiMessageTaskModel(this.dbpath);
  }

  async createTask(request: CreateAiMessageTaskRequest): Promise<number> {
    await this.ensureConnection();

    if (!request.message || request.message.trim().length === 0) {
      throw new Error("Message is required");
    }
    if (!request.name || request.name.trim().length === 0) {
      throw new Error("Name is required");
    }

    const allowedTools =
      request.allowedTools ?? AI_MESSAGE_TASK_DEFAULTS.allowedTools;

    const conversationId = new AIChatV2Module().createConversationIfNeeded(
      request.conversationId
    );

    const workspacePath = await this.resolveWorkspacePath(
      conversationId,
      request.workspacePath
    );

    const entity: Partial<AiMessageTaskEntity> = {
      name: request.name.trim(),
      description: request.description?.trim() ?? undefined,
      message: request.message.trim(),
      system_prompt: request.systemPrompt?.trim() ?? undefined,
      model: request.model ?? undefined,
      conversation_id: conversationId,
      allowed_tools_json: JSON.stringify(allowedTools),
      auto_approve_tools:
        request.autoApproveTools ?? AI_MESSAGE_TASK_DEFAULTS.autoApproveTools,
      max_tool_calls:
        request.maxToolCalls ?? AI_MESSAGE_TASK_DEFAULTS.maxToolCalls,
      max_runtime_ms:
        request.maxRuntimeMs ?? AI_MESSAGE_TASK_DEFAULTS.maxRuntimeMs,
      max_continue_calls:
        request.maxContinueCalls ?? AI_MESSAGE_TASK_DEFAULTS.maxContinueCalls,
      status: "active",
      source_type: "schedule_ui",
      workspace_path: workspacePath,
    };

    // UCS-15/16: validate and persist the UI-only typed opt-in. The binding
    // hash is computed here (main process), never accepted from the renderer.
    const taskPolicy = {
      prompt: entity.message ?? "",
      allowedTools,
      allowSkills: false,
      allowMcp: false,
      allowSubagents: false,
    };
    if (request.untrustedSinkOptIn !== undefined && request.untrustedSinkOptIn !== null) {
      const validation = validateOptInRequest({
        confirmedPhrase: request.untrustedSinkOptIn.confirmedPhrase,
        sinkTools: request.untrustedSinkOptIn.sinkTools,
        allowedTools,
      });
      if (!validation.ok) {
        throw new Error(`Invalid untrusted opt-in: ${validation.reason}`);
      }
      const record = buildOptInRecord({
        confirmedPhrase: request.untrustedSinkOptIn.confirmedPhrase,
        sinkTools: request.untrustedSinkOptIn.sinkTools,
        allowedTools,
        prompt: taskPolicy.prompt,
        allowSkills: taskPolicy.allowSkills,
        allowMcp: taskPolicy.allowMcp,
        allowSubagents: taskPolicy.allowSubagents,
      });
      entity.untrusted_sink_opt_in_json = JSON.stringify(record);
    }

    return this.model.create(entity);
  }

  async updateTask(
    request: UpdateAiMessageTaskRequest,
  ): Promise<UpdateAiMessageTaskResult> {
    await this.ensureConnection();

    const existing = await this.model.getById(request.id);
    if (!existing) {
      throw new Error(`AI message task ${request.id} not found`);
    }

    const updates: Partial<AiMessageTaskEntity> = {};

    if (request.name !== undefined) updates.name = request.name.trim();
    if (request.description !== undefined)
      updates.description = request.description?.trim() ?? undefined;
    if (request.message !== undefined) updates.message = request.message.trim();
    if (request.systemPrompt !== undefined)
      updates.system_prompt = request.systemPrompt?.trim() ?? undefined;
    if (request.model !== undefined) updates.model = request.model;
    if (request.conversationId !== undefined)
      updates.conversation_id = request.conversationId;
    if (request.allowedTools !== undefined)
      updates.allowed_tools_json = JSON.stringify(request.allowedTools);
    if (request.autoApproveTools !== undefined)
      updates.auto_approve_tools = request.autoApproveTools;
    if (request.maxToolCalls !== undefined)
      updates.max_tool_calls = request.maxToolCalls;
    if (request.maxRuntimeMs !== undefined)
      updates.max_runtime_ms = request.maxRuntimeMs;
    if (request.maxContinueCalls !== undefined)
      updates.max_continue_calls = request.maxContinueCalls;
    if (request.status !== undefined) updates.status = request.status;
    if (request.workspacePath !== undefined) {
      const requested = request.workspacePath?.trim() ?? "";
      const current = existing.workspace_path?.trim() ?? "";
      if (requested !== current) {
        const conversationId = this.ensureConversationId(
          updates.conversation_id ?? existing.conversation_id
        );
        updates.conversation_id = conversationId;
        updates.workspace_path = await this.resolveWorkspacePath(
          conversationId,
          request.workspacePath
        );
      }
    }

    // UCS-15/16: whenever the loop's prompt, allowed tools, or capability
    // switches change without a fresh renderer-validated opt-in, the opt-in
    // is cleared so the user must confirm again (scheduledLoop.untrusted.cleared).
    const bindingChanged =
      (request.message !== undefined &&
        request.message.trim() !== (existing.message ?? "").trim()) ||
      request.allowedTools !== undefined ||
      request.autoApproveTools !== undefined;
    let optInCleared = false;
    if (bindingChanged || request.untrustedSinkOptIn !== undefined) {
      const nextPolicy = {
        prompt: (updates.message ?? existing.message ?? "").trim(),
        allowedTools: request.allowedTools ?? this.parseAllowedTools(existing),
        allowSkills: existing.allow_skills ?? false,
        allowMcp: existing.allow_mcp ?? false,
        allowSubagents: existing.allow_subagents ?? false,
      };
      if (
        request.untrustedSinkOptIn !== undefined &&
        request.untrustedSinkOptIn !== null
      ) {
        const validation = validateOptInRequest({
          confirmedPhrase: request.untrustedSinkOptIn.confirmedPhrase,
          sinkTools: request.untrustedSinkOptIn.sinkTools,
          allowedTools: nextPolicy.allowedTools,
        });
        if (!validation.ok) {
          throw new Error(`Invalid untrusted opt-in: ${validation.reason}`);
        }
        const record = buildOptInRecord({
          confirmedPhrase: request.untrustedSinkOptIn.confirmedPhrase,
          sinkTools: request.untrustedSinkOptIn.sinkTools,
          allowedTools: nextPolicy.allowedTools,
          prompt: nextPolicy.prompt,
          allowSkills: nextPolicy.allowSkills,
          allowMcp: nextPolicy.allowMcp,
          allowSubagents: nextPolicy.allowSubagents,
        });
        updates.untrusted_sink_opt_in_json = JSON.stringify(record);
      } else {
        if (existing.untrusted_sink_opt_in_json) {
          updates.untrusted_sink_opt_in_json = null;
          optInCleared = true;
        }
      }
    }

    await this.model.update(request.id, updates);
    return { optInCleared };
  }

  private ensureConversationId(existing: string | null | undefined): string {
    if (existing && existing.startsWith("v2-")) {
      return existing;
    }
    return new AIChatV2Module().createConversationIfNeeded(
      existing ?? undefined
    );
  }

  /**
   * Persist and approve a workspace directory for the task conversation.
   * `undefined` leaves the path unchanged (caller should not call).
   * `null` or blank clears it.
   */
  private async resolveWorkspacePath(
    conversationId: string,
    workspacePath: string | null | undefined
  ): Promise<string | null> {
    if (workspacePath === undefined || workspacePath === null) {
      if (workspacePath === null) {
        await clearApprovedWorkspace(conversationId);
      }
      return null;
    }
    const trimmed = workspacePath.trim();
    if (!trimmed) {
      await clearApprovedWorkspace(conversationId);
      return null;
    }
    return bindApprovedWorkspace(conversationId, trimmed);
  }

  async getTask(id: number): Promise<AiMessageTaskEntity | null> {
    await this.ensureConnection();
    return this.model.getById(id);
  }

  async listTasks(
    page = 1,
    limit = 50
  ): Promise<{ items: AiMessageTaskEntity[]; total: number }> {
    await this.ensureConnection();
    return this.model.list(page, limit);
  }

  async deleteTask(id: number): Promise<void> {
    await this.ensureConnection();

    const existing = await this.model.getById(id);
    if (!existing) {
      throw new Error(`AI message task ${id} not found`);
    }

    await this.model.deleteById(id);
  }

  async updateLastRunResult(
    id: number,
    resultSummary: string | null,
    errorMessage: string | null
  ): Promise<void> {
    await this.ensureConnection();
    await this.model.updateLastRun(id, resultSummary, errorMessage);
  }

  /** Parse and return the allowed tools list from JSON. */
  parseAllowedTools(task: AiMessageTaskEntity): readonly string[] {
    try {
      return JSON.parse(task.allowed_tools_json ?? "[]") as string[];
    } catch {
      return [];
    }
  }
}
