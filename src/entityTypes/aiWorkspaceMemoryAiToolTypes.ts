/**
 * Zod input schemas and result shapes for the workspace-memory AI tools.
 *
 * These write the same store the workspace folder memory list reads, so
 * "please remember ..." shows up in the folder instead of only in chat.
 */

import { z } from "zod";
import type {
  AIWorkspaceMemoryStatus,
  AIWorkspaceMemoryType,
} from "@/entityTypes/aiWorkspaceMemoryTypes";

export const AI_WORKSPACE_MEMORY_TOOL_LIMITS = {
  title: 200,
  content: 4000,
  listDefaultLimit: 20,
  listMaxLimit: 50,
  dedupeScanCap: 200,
} as const;

/** Returned when the conversation has no approved workspace folder. */
export const WORKSPACE_MEMORY_TOOL_NO_WORKSPACE = "NO_WORKSPACE" as const;

const memoryTypeSchema = z.enum([
  "project",
  "decision",
  "workflow",
  "convention",
  "reference",
  "warning",
]);

export const saveWorkspaceMemoryInputSchema = z.object({
  title: z
    .string()
    .trim()
    .min(1)
    .max(AI_WORKSPACE_MEMORY_TOOL_LIMITS.title)
    .describe(
      "Short, stable label (e.g. 'Article publishing rules'). Re-saving the same title updates that memory."
    ),
  content: z
    .string()
    .trim()
    .min(1)
    .max(AI_WORKSPACE_MEMORY_TOOL_LIMITS.content)
    .describe(
      "Self-contained memory body. A future conversation in this workspace must be able to act on it alone."
    ),
  type: memoryTypeSchema.default("workflow"),
  memory_id: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe(
      "Existing workspace memory id to update (from list_workspace_memories)."
    ),
  update_if_same_title: z
    .boolean()
    .default(true)
    .describe(
      "When no memory_id is given, update the active memory whose title matches (case-insensitive) instead of creating a duplicate."
    ),
});

export const listWorkspaceMemoriesInputSchema = z.object({
  query: z.string().trim().min(1).max(200).optional(),
  type: memoryTypeSchema.optional(),
  status: z.enum(["active", "archived", "contradicted", "all"]).default("active"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(AI_WORKSPACE_MEMORY_TOOL_LIMITS.listMaxLimit)
    .default(AI_WORKSPACE_MEMORY_TOOL_LIMITS.listDefaultLimit),
});

export const deleteWorkspaceMemoryInputSchema = z.object({
  memory_id: z.string().trim().min(1).max(80),
});

export type SaveWorkspaceMemoryParsed = z.infer<
  typeof saveWorkspaceMemoryInputSchema
>;
export type ListWorkspaceMemoriesParsed = z.infer<
  typeof listWorkspaceMemoriesInputSchema
>;
export type DeleteWorkspaceMemoryParsed = z.infer<
  typeof deleteWorkspaceMemoryInputSchema
>;

export interface WorkspaceMemorySummary {
  memoryId: string;
  type: AIWorkspaceMemoryType;
  title: string;
  content: string;
  status: AIWorkspaceMemoryStatus;
  createdAt: string;
  updatedAt: string;
}

export type WorkspaceMemoryToolErrorCode =
  | "INVALID_INPUT"
  | "NOT_FOUND"
  | "NO_WORKSPACE"
  | "NO_CONVERSATION"
  | "SAVE_FAILED"
  | "LIST_FAILED"
  | "DELETE_FAILED";

export interface WorkspaceMemoryToolError {
  success: false;
  code: WorkspaceMemoryToolErrorCode;
  error: string;
}

export type WorkspaceMemorySaveOutcome =
  | {
      success: true;
      action: "created" | "updated";
      matchedExistingByTitle?: boolean;
      /** This row is the workspace folder memory the user sees. */
      folderMemory: true;
      instruction: string;
      memory: WorkspaceMemorySummary;
    }
  | WorkspaceMemoryToolError;

export type WorkspaceMemoryListOutcome =
  | {
      success: true;
      memories: WorkspaceMemorySummary[];
      returned: number;
      truncated: boolean;
    }
  | WorkspaceMemoryToolError;

export type WorkspaceMemoryDeleteOutcome =
  | {
      success: true;
      memoryId: string;
      action: "archived";
    }
  | WorkspaceMemoryToolError;
