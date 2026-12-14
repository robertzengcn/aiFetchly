import { z } from "zod";

/**
 * IPC payload schema for the tool-call detail surface
 * (AI_CHAT_V2_TOOL_CALL_DETAIL).
 *
 * Uses the repo's `zod` (v3) entrypoint because the validated-handler wrapper
 * is typed against it (same reason as `@/schemas/ipc/toolResult`).
 *
 * The renderer supplies only the two identifiers it already holds from the
 * transcript row; everything else (arguments, result, receipts) is derived by
 * the main process from the persisted rows, so no untrusted detail fields are
 * accepted. `conversationId` scopes the row lookup — a guessed toolCallId can
 * never resolve against another conversation.
 */

const toolCallIdField = z
  .string()
  .min(1, "toolCallId is required")
  .max(200, "toolCallId must be at most 200 characters");

export const aiChatToolCallDetailInputSchema = z
  .object({
    conversationId: z
      .string()
      .min(1, "conversationId is required")
      .max(100)
      .refine(
        (value) => value.startsWith("v2-"),
        "conversationId must be a v2- conversation id"
      ),
    toolCallId: toolCallIdField,
  })
  .strict();
