/**
 * Workspace-memory AI tools.
 *
 * Writes the store behind the workspace folder memory list. A standing rule
 * the user asks the model to remember ("record published articles to a file;
 * never publish duplicates") is persisted immediately, and the folder count
 * can update. Personal memories that must follow the user across every
 * workspace stay on the user-memory tools.
 *
 * Layering: this file validates args and formats compact results. The service
 * resolves the approved workspace. The module owns the database.
 */

import { ZodError } from "zod";
import {
  AIWorkspaceMemoryService,
  WORKSPACE_MEMORY_NO_WORKSPACE_MESSAGE,
} from "@/service/AIWorkspaceMemoryService";
import type { SkillExecutionContext } from "@/entityTypes/skillTypes";
import type { AIWorkspaceMemoryView } from "@/entityTypes/aiWorkspaceMemoryTypes";
import {
  AI_WORKSPACE_MEMORY_TOOL_LIMITS,
  WORKSPACE_MEMORY_TOOL_NO_WORKSPACE,
  deleteWorkspaceMemoryInputSchema,
  listWorkspaceMemoriesInputSchema,
  saveWorkspaceMemoryInputSchema,
} from "@/entityTypes/aiWorkspaceMemoryAiToolTypes";
import type {
  DeleteWorkspaceMemoryParsed,
  ListWorkspaceMemoriesParsed,
  SaveWorkspaceMemoryParsed,
  WorkspaceMemoryDeleteOutcome,
  WorkspaceMemoryListOutcome,
  WorkspaceMemorySaveOutcome,
  WorkspaceMemorySummary,
  WorkspaceMemoryToolError,
  WorkspaceMemoryToolErrorCode,
} from "@/entityTypes/aiWorkspaceMemoryAiToolTypes";

const SAVED_INSTRUCTION =
  "Memory saved to this workspace folder. If the user also asked you to continue other work, do that now. Do not end the turn with only an acknowledgement.";

export interface WorkspaceMemoryToolGateway {
  list(
    input: Parameters<AIWorkspaceMemoryService["list"]>[0]
  ): Promise<AIWorkspaceMemoryView[]>;
  getMemory(
    conversationId: string,
    memoryId: string
  ): Promise<AIWorkspaceMemoryView | null>;
  createChatMemory(
    input: Parameters<AIWorkspaceMemoryService["createChatMemory"]>[0]
  ): Promise<AIWorkspaceMemoryView>;
  update(
    input: Parameters<AIWorkspaceMemoryService["update"]>[0]
  ): Promise<AIWorkspaceMemoryView>;
  archive(conversationId: string, memoryId: string): Promise<void>;
}

export interface AIWorkspaceMemoryAiToolsDeps {
  gateway?: WorkspaceMemoryToolGateway;
}

function toolError(
  code: WorkspaceMemoryToolErrorCode,
  error: string
): WorkspaceMemoryToolError {
  return { success: false, code, error };
}

function isNoWorkspace(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message === WORKSPACE_MEMORY_NO_WORKSPACE_MESSAGE
  );
}

function mapError(
  defaultCode: WorkspaceMemoryToolErrorCode,
  error: unknown
): WorkspaceMemoryToolError {
  if (isNoWorkspace(error)) {
    return toolError(
      WORKSPACE_MEMORY_TOOL_NO_WORKSPACE,
      "This chat has no approved workspace folder. Call save_user_memory instead, or ask the user to choose a workspace."
    );
  }
  if (error instanceof ZodError) {
    const messages = error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    return toolError("INVALID_INPUT", `Invalid input: ${messages}`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return toolError(defaultCode, message);
}

function toSummary(view: AIWorkspaceMemoryView): WorkspaceMemorySummary {
  return {
    memoryId: view.memoryId,
    type: view.type,
    title: view.title,
    content: view.content,
    status: view.status,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  };
}

function sameTitle(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function conversationIdOf(context?: SkillExecutionContext): string | null {
  const id = context?.conversationId?.trim() ?? "";
  return id.length > 0 ? id : null;
}

function saved(
  action: "created" | "updated",
  memory: WorkspaceMemorySummary,
  matchedExistingByTitle?: boolean
): WorkspaceMemorySaveOutcome {
  return {
    success: true,
    action,
    ...(matchedExistingByTitle ? { matchedExistingByTitle: true } : {}),
    folderMemory: true,
    instruction: SAVED_INSTRUCTION,
    memory,
  };
}

export class AIWorkspaceMemoryAiTools {
  constructor(private readonly deps: AIWorkspaceMemoryAiToolsDeps = {}) {}

  private getGateway(): WorkspaceMemoryToolGateway {
    return this.deps.gateway ?? new AIWorkspaceMemoryService();
  }

  async saveMemory(
    args: Record<string, unknown>,
    context?: SkillExecutionContext
  ): Promise<WorkspaceMemorySaveOutcome> {
    const conversationId = conversationIdOf(context);
    if (!conversationId) {
      return toolError(
        "NO_CONVERSATION",
        "save_workspace_memory must run inside a conversation."
      );
    }
    let input: SaveWorkspaceMemoryParsed;
    try {
      input = saveWorkspaceMemoryInputSchema.parse(args);
    } catch (error) {
      return mapError("INVALID_INPUT", error);
    }

    const gateway = this.getGateway();
    try {
      if (input.memory_id) {
        const existing = await gateway.getMemory(conversationId, input.memory_id);
        if (!existing) {
          return toolError(
            "NOT_FOUND",
            `No workspace memory with id ${input.memory_id}. Call list_workspace_memories to find valid ids.`
          );
        }
        const updated = await gateway.update({
          conversationId,
          memoryId: existing.memoryId,
          title: input.title,
          content: input.content,
          type: input.type,
        });
        return saved("updated", toSummary(updated));
      }

      if (input.update_if_same_title) {
        const active = await gateway.list({
          conversationId,
          status: "active",
          limit: AI_WORKSPACE_MEMORY_TOOL_LIMITS.dedupeScanCap,
        });
        const match = active.find((row) => sameTitle(row.title, input.title));
        if (match) {
          const updated = await gateway.update({
            conversationId,
            memoryId: match.memoryId,
            title: input.title,
            content: input.content,
            type: input.type,
          });
          return saved("updated", toSummary(updated), true);
        }
      }

      const created = await gateway.createChatMemory({
        conversationId,
        type: input.type,
        title: input.title,
        content: input.content,
        sourceConversationId: conversationId,
      });
      return saved("created", toSummary(created));
    } catch (error) {
      return mapError("SAVE_FAILED", error);
    }
  }

  async listMemories(
    args: Record<string, unknown>,
    context?: SkillExecutionContext
  ): Promise<WorkspaceMemoryListOutcome> {
    const conversationId = conversationIdOf(context);
    if (!conversationId) {
      return toolError(
        "NO_CONVERSATION",
        "list_workspace_memories must run inside a conversation."
      );
    }
    let input: ListWorkspaceMemoriesParsed;
    try {
      input = listWorkspaceMemoriesInputSchema.parse(args);
    } catch (error) {
      return mapError("INVALID_INPUT", error);
    }

    try {
      const rows = await this.getGateway().list({
        conversationId,
        status: input.status,
        type: input.type,
        query: input.query,
        limit: input.limit + 1,
        offset: 0,
      });
      const truncated = rows.length > input.limit;
      const page = rows.slice(0, input.limit).map(toSummary);
      return {
        success: true,
        memories: page,
        returned: page.length,
        truncated,
      };
    } catch (error) {
      return mapError("LIST_FAILED", error);
    }
  }

  async deleteMemory(
    args: Record<string, unknown>,
    context?: SkillExecutionContext
  ): Promise<WorkspaceMemoryDeleteOutcome> {
    const conversationId = conversationIdOf(context);
    if (!conversationId) {
      return toolError(
        "NO_CONVERSATION",
        "delete_workspace_memory must run inside a conversation."
      );
    }
    let input: DeleteWorkspaceMemoryParsed;
    try {
      input = deleteWorkspaceMemoryInputSchema.parse(args);
    } catch (error) {
      return mapError("INVALID_INPUT", error);
    }

    const gateway = this.getGateway();
    try {
      const existing = await gateway.getMemory(conversationId, input.memory_id);
      if (!existing) {
        return toolError(
          "NOT_FOUND",
          `No workspace memory with id ${input.memory_id}. Call list_workspace_memories to find valid ids.`
        );
      }
      await gateway.archive(conversationId, existing.memoryId);
      return {
        success: true,
        memoryId: existing.memoryId,
        action: "archived",
      };
    } catch (error) {
      return mapError("DELETE_FAILED", error);
    }
  }
}

let defaultTools: AIWorkspaceMemoryAiTools | null = null;

function getDefaultTools(): AIWorkspaceMemoryAiTools {
  if (!defaultTools) {
    defaultTools = new AIWorkspaceMemoryAiTools();
  }
  return defaultTools;
}

export function _resetDefaultAIWorkspaceMemoryAiToolsForTesting(): void {
  defaultTools = null;
}

export async function saveWorkspaceMemoryForAi(
  args: Record<string, unknown>,
  context?: SkillExecutionContext
): Promise<WorkspaceMemorySaveOutcome> {
  return getDefaultTools().saveMemory(args, context);
}

export async function listWorkspaceMemoriesForAi(
  args: Record<string, unknown>,
  context?: SkillExecutionContext
): Promise<WorkspaceMemoryListOutcome> {
  return getDefaultTools().listMemories(args, context);
}

export async function deleteWorkspaceMemoryForAi(
  args: Record<string, unknown>,
  context?: SkillExecutionContext
): Promise<WorkspaceMemoryDeleteOutcome> {
  return getDefaultTools().deleteMemory(args, context);
}
