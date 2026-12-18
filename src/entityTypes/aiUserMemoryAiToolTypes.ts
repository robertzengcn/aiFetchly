/**
 * Shared types and zod input schemas for the durable user-memory AI tools.
 *
 * These tools let the AI assistant save, list, and archive durable memories
 * during a chat turn, so a user instruction like "please remember, after an
 * article is published, record it to a file and never publish duplicates"
 * becomes a persisted memory instead of a reply that is forgotten when the
 * conversation ends.
 *
 * Results returned to the model are compact memory summaries — never internal
 * ids, confidence bookkeeping, or raw rows beyond what the model needs.
 *
 * Following the established AI-tools convention (knowledgeLibraryAiToolTypes,
 * scheduleAiToolTypes), the zod input schemas live alongside the types here
 * and are used by the service layer to parse raw LLM tool arguments.
 */

import { z } from "zod";
import type {
  AIUserMemoryStatus,
  AIUserMemoryType,
} from "@/entityTypes/aiUserMemoryTypes";

// ---------------------------------------------------------------------------
// Shared limits (kept in sync with AIUserMemoryModule's validation caps)
// ---------------------------------------------------------------------------

export const AI_USER_MEMORY_TOOL_LIMITS = {
  /** Model-facing title cap (module allows 200; tighter cap keeps results compact). */
  title: 120,
  /** Model-facing content cap (module allows 8000; tighter cap keeps the retrieval pool lean). */
  content: 4000,
  /** Default/max rows returned by the list tool in one call. */
  listDefaultLimit: 20,
  listMaxLimit: 50,
  /** Max rows scanned for the same-title dedupe lookup. */
  dedupeScanCap: 200,
} as const;

// ---------------------------------------------------------------------------
// zod input schemas (parse raw LLM args before any DB work)
// ---------------------------------------------------------------------------

const memoryTypeSchema = z.enum([
  "preference",
  "fact",
  "decision",
  "reference",
  "workflow",
]);

/**
 * Input schema for `save_user_memory`.
 *
 * `memory_id` targets an exact update (the model passes an id it obtained from
 * `list_user_memories` or from a previous save result). Without `memory_id`,
 * the service dedupes on title: an existing ACTIVE memory with the same
 * (case-insensitive) title is updated instead of duplicated, so re-stating a
 * standing instruction never piles up copies.
 */
export const saveUserMemoryInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(AI_USER_MEMORY_TOOL_LIMITS.title)
    .describe("Short, stable label (e.g. 'Article publishing rules')."),
  content: z
    .string()
    .trim()
    .min(1)
    .max(AI_USER_MEMORY_TOOL_LIMITS.content)
    .describe(
      "Self-contained memory body — a future conversation must be able to act on it without extra context."
    ),
  type: memoryTypeSchema.default("fact"),
  memory_id: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe("Existing memory id to update (from list_user_memories)."),
  update_if_same_title: z
    .boolean()
    .default(true)
    .describe(
      "When no memory_id is given, update the active memory whose title matches (case-insensitive) instead of creating a duplicate."
    ),
});

/** Input schema for `list_user_memories`. */
export const listUserMemoriesInputSchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  type: memoryTypeSchema.optional(),
  status: z.enum(["active", "archived", "all"]).default("active"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(AI_USER_MEMORY_TOOL_LIMITS.listMaxLimit)
    .default(AI_USER_MEMORY_TOOL_LIMITS.listDefaultLimit),
});

/** Input schema for `delete_user_memory` (archives; restorable via the Memories page). */
export const deleteUserMemoryInputSchema = z.object({
  memory_id: z.string().trim().min(1).max(80),
});

/** Parsed input types (after zod applies defaults). */
export type SaveUserMemoryParsed = z.infer<typeof saveUserMemoryInputSchema>;
export type ListUserMemoriesParsed = z.infer<
  typeof listUserMemoriesInputSchema
>;
export type DeleteUserMemoryParsed = z.infer<typeof deleteUserMemoryInputSchema>;

// ---------------------------------------------------------------------------
// Tool result shapes (compact, model-facing)
// ---------------------------------------------------------------------------

/** Compact memory summary sent to the model — never raw rows or bookkeeping. */
export interface UserMemorySummary {
  memoryId: string;
  type: AIUserMemoryType;
  title: string;
  content: string;
  status: AIUserMemoryStatus;
  createdAt: string;
  updatedAt: string;
}

export type UserMemoryToolErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "SAVE_FAILED"
  | "LIST_FAILED"
  | "DELETE_FAILED";

export interface UserMemoryToolError {
  success: false;
  code: UserMemoryToolErrorCode;
  error: string;
}

export type UserMemorySaveOutcome =
  | {
      success: true;
      /** "created" = new memory row; "updated" = existing memory refreshed. */
      action: "created" | "updated";
      /** Populated when an existing same-title memory was updated by dedupe. */
      matchedExistingByTitle?: boolean;
      memory: UserMemorySummary;
    }
  | UserMemoryToolError;

export type UserMemoryListOutcome =
  | {
      success: true;
      memories: UserMemorySummary[];
      returned: number;
      /** True when the scan cap was hit — more memories may exist. */
      truncated: boolean;
    }
  | UserMemoryToolError;

export type UserMemoryDeleteOutcome =
  | {
      success: true;
      memoryId: string;
      /** The memory is archived (soft-deleted), not permanently removed. */
      action: "archived";
    }
  | UserMemoryToolError;
