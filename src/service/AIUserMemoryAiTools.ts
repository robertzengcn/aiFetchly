/**
 * Durable user-memory AI tools.
 *
 * Service layer that turns validated LLM tool arguments into calls against the
 * existing AIUserMemoryModule. Gives the chat model a real function call for
 * "please remember X" so a standing instruction ("after an article is
 * published, record it to a file; never publish duplicates") is PERSISTED at
 * the moment the user states it — not hours later via the auto-dream
 * consolidation run (which only fires every 24h after ≥5 changed sources).
 *
 * Layering (project rule — never touch the DB outside Model/Module):
 *   AI tool layer (this file) -> validate args, dedupe, format compact results
 *   Module layer              -> AIUserMemoryModule (business rules)
 *   Model layer               -> database access
 *
 * Deletion is an ARCHIVE (soft delete): hidden from retrieval, restorable from
 * the Memories page. Nothing is permanently destroyed by the model.
 */

import { ZodError } from "zod";
import { AIUserMemoryModule } from "@/modules/AIUserMemoryModule";
import type { SkillExecutionContext } from "@/entityTypes/skillTypes";
import type {
  AIUserMemorySourceKind,
  AIUserMemoryView,
} from "@/entityTypes/aiUserMemoryTypes";
import {
  deleteUserMemoryInputSchema,
  listUserMemoriesInputSchema,
  saveUserMemoryInputSchema,
  AI_USER_MEMORY_TOOL_LIMITS,
} from "@/entityTypes/aiUserMemoryAiToolTypes";
import type {
  DeleteUserMemoryParsed,
  ListUserMemoriesParsed,
  SaveUserMemoryParsed,
  UserMemoryDeleteOutcome,
  UserMemoryListOutcome,
  UserMemorySaveOutcome,
  UserMemorySummary,
  UserMemoryToolError,
  UserMemoryToolErrorCode,
} from "@/entityTypes/aiUserMemoryAiToolTypes";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Build a structured tool error payload. */
function toolError(
  code: UserMemoryToolErrorCode,
  error: string
): UserMemoryToolError {
  return { success: false, code, error };
}

/**
 * Map a thrown value to a tool error, surfacing Zod validation issues as
 * INVALID_INPUT and everything else as the supplied default code.
 */
function mapError(
  defaultCode: UserMemoryToolErrorCode,
  error: unknown
): UserMemoryToolError {
  if (error instanceof ZodError) {
    const messages = error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    return toolError("INVALID_INPUT", `Invalid input: ${messages}`);
  }
  const message = error instanceof Error ? error.message : String(error);
  return toolError(defaultCode, message);
}

/** Map an AIUserMemoryView to a compact, model-facing summary. */
function toMemorySummary(view: AIUserMemoryView): UserMemorySummary {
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

/** Case-insensitive title equality used by the dedupe path. */
function sameTitle(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export interface AIUserMemoryAiToolsDeps {
  memoryModule?: AIUserMemoryModule;
}

export class AIUserMemoryAiTools {
  constructor(private readonly deps: AIUserMemoryAiToolsDeps = {}) {}

  private getMemoryModule(): AIUserMemoryModule {
    return this.deps.memoryModule ?? new AIUserMemoryModule();
  }

  /**
   * Save (create or update) a durable memory. With `memory_id` the exact
   * memory is updated; otherwise the same-title dedupe keeps re-stated
   * instructions from piling up duplicate rows. The memory is attributed to
   * the current conversation so retrieval ranks it first there.
   */
  async saveMemory(
    args: Record<string, unknown>,
    context?: SkillExecutionContext
  ): Promise<UserMemorySaveOutcome> {
    let input: SaveUserMemoryParsed;
    try {
      input = saveUserMemoryInputSchema.parse(args);
    } catch (error) {
      return mapError("INVALID_INPUT", error);
    }

    const module = this.getMemoryModule();
    try {
      // Explicit id path: update that exact memory (404 when unknown).
      if (input.memory_id) {
        const existing = await module.getMemory(input.memory_id);
        if (!existing) {
          return toolError(
            "NOT_FOUND",
            `No memory with id ${input.memory_id}. Call list_user_memories to find valid ids.`
          );
        }
        const updated = await module.updateMemory({
          memoryId: existing.memoryId,
          title: input.title,
          content: input.content,
          type: input.type,
        });
        return {
          success: true,
          action: "updated",
          memory: toMemorySummary(updated),
        };
      }

      // Dedupe path: an ACTIVE memory with the same title is refreshed instead
      // of duplicated, so "remember: don't publish duplicates" said twice stays
      // one memory.
      if (input.update_if_same_title) {
        const active = await module.listMemories({
          status: "active",
          limit: AI_USER_MEMORY_TOOL_LIMITS.dedupeScanCap,
        });
        const match = active.find((m) => sameTitle(m.title, input.title));
        if (match) {
          const updated = await module.updateMemory({
            memoryId: match.memoryId,
            title: input.title,
            content: input.content,
            type: input.type,
          });
          return {
            success: true,
            action: "updated",
            matchedExistingByTitle: true,
            memory: toMemorySummary(updated),
          };
        }
      }

      const sourceKind: AIUserMemorySourceKind = "chat_v2";
      const created = await module.createMemory({
        type: input.type,
        title: input.title,
        content: input.content,
        sourceKind,
        sourceConversationId: context?.conversationId,
      });
      return {
        success: true,
        action: "created",
        memory: toMemorySummary(created),
      };
    } catch (error) {
      return mapError("SAVE_FAILED", error);
    }
  }

  /**
   * List memories with optional query/type/status filter. Read-only.
   */
  async listMemories(
    args: Record<string, unknown>
  ): Promise<UserMemoryListOutcome> {
    let input: ListUserMemoriesParsed;
    try {
      input = listUserMemoriesInputSchema.parse(args);
    } catch (error) {
      return mapError("INVALID_INPUT", error);
    }

    const module = this.getMemoryModule();
    try {
      // Scan slightly past the page size to report truncation honestly.
      const rows = await module.listMemories({
        status: input.status,
        type: input.type,
        query: input.query,
        limit: input.limit,
        offset: 0,
      });
      const truncated = rows.length > input.limit;
      const page = rows.slice(0, input.limit).map(toMemorySummary);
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

  /**
   * Archive a memory by exact id (soft delete). Archived memories stop being
   * injected into future chats and can be restored from the Memories page.
   */
  async deleteMemory(
    args: Record<string, unknown>
  ): Promise<UserMemoryDeleteOutcome> {
    let input: DeleteUserMemoryParsed;
    try {
      input = deleteUserMemoryInputSchema.parse(args);
    } catch (error) {
      return mapError("INVALID_INPUT", error);
    }

    const module = this.getMemoryModule();
    try {
      const existing = await module.getMemory(input.memory_id);
      if (!existing) {
        return toolError(
          "NOT_FOUND",
          `No memory with id ${input.memory_id}. Call list_user_memories to find valid ids.`
        );
      }
      await module.archiveMemory(existing.memoryId);
      return { success: true, memoryId: existing.memoryId, action: "archived" };
    } catch (error) {
      return mapError("DELETE_FAILED", error);
    }
  }
}

// ---------------------------------------------------------------------------
// Module-level wrappers used by the skill registry (same convention as
// KnowledgeLibraryAiTools / ScheduleAiTools).
// ---------------------------------------------------------------------------

let defaultTools: AIUserMemoryAiTools | null = null;

function getDefaultTools(): AIUserMemoryAiTools {
  if (!defaultTools) {
    defaultTools = new AIUserMemoryAiTools();
  }
  return defaultTools;
}

/** Test-only: drop the memoized default instance. */
export function _resetDefaultAIUserMemoryAiToolsForTesting(): void {
  defaultTools = null;
}

export async function saveUserMemoryForAi(
  args: Record<string, unknown>,
  context?: SkillExecutionContext
): Promise<UserMemorySaveOutcome> {
  return getDefaultTools().saveMemory(args, context);
}

export async function listUserMemoriesForAi(
  args: Record<string, unknown>
): Promise<UserMemoryListOutcome> {
  return getDefaultTools().listMemories(args);
}

export async function deleteUserMemoryForAi(
  args: Record<string, unknown>
): Promise<UserMemoryDeleteOutcome> {
  return getDefaultTools().deleteMemory(args);
}
