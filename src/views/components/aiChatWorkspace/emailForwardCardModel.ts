import type { ChatV2MessageView } from "@/entityTypes/aiChatV2Types";
import { MessageType } from "@/entityTypes/commonType";

export interface EmailForwardDraftCardRef {
  readonly draftId: number;
  readonly revisionId?: number;
}

function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractDraftToolRef(
  result: Record<string, unknown>,
  hasError: boolean
): EmailForwardDraftCardRef | null {
  if (result.success === false || hasError) return null;
  const nested = asRecord(result.result);
  const draft = asRecord(result.draft) ?? asRecord(nested?.draft);
  const draftId = asPositiveInt(draft?.draftId);
  if (draftId === undefined) return null;
  const revisionId = asPositiveInt(draft?.revisionId);
  return revisionId !== undefined ? { draftId, revisionId } : { draftId };
}

function extractBlockedForwardRef(
  result: Record<string, unknown>
): EmailForwardDraftCardRef | null {
  if (
    result.organizationGateBlocked !== true ||
    result.code !== "review_required"
  ) {
    return null;
  }
  const draftId = asPositiveInt(result.draftId ?? result.draft_id);
  if (draftId === undefined) return null;
  const revisionId = asPositiveInt(result.revisionId ?? result.revision_id);
  return revisionId !== undefined ? { draftId, revisionId } : { draftId };
}

/**
 * Extracts a persisted forward draft reference from a chat tool-result message
 * so the workspace transcript can render the interactive Forward review card:
 * - `create_email_forward_draft` / `update_email_forward_draft` on success
 * - `send_email_forward` when gated with `organizationGateBlocked` (`review_required`)
 */
export function emailForwardDraftRef(
  message: ChatV2MessageView
): EmailForwardDraftCardRef | null {
  if (message.messageType !== MessageType.TOOL_RESULT) return null;
  const result = asRecord(message.metadata?.toolResult);
  if (!result) return null;
  const toolName = String(message.metadata?.toolName || "");
  if (
    toolName === "create_email_forward_draft" ||
    toolName === "update_email_forward_draft"
  ) {
    return extractDraftToolRef(result, Boolean(message.metadata?.error));
  }
  if (toolName === "send_email_forward") {
    return extractBlockedForwardRef(result);
  }
  return null;
}
