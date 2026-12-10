import { isModelDeclaredSkipReview } from "@/entityTypes/outboundEmailDeliveryTypes";
import {
  canHonorForwardSkipReview,
  prepareTrustedIntentText,
  resolveEmailOrganizationIntent,
} from "@/service/emailOrganization/EmailOrganizationIntentResolver";

export interface OrganizationMutationGateInput {
  readonly toolName: string;
  readonly rawArguments: unknown;
  readonly rawUserText: string;
  readonly conversationId: string;
  readonly resolvePayloadBinding: (input: {
    toolName: string;
    args: unknown;
    userText: string;
    conversationId: string;
  }) => Promise<boolean>;
}

export type OrganizationMutationGateDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly reason: string;
      readonly payload: Record<string, unknown>;
    };

function parseToolArguments(raw: unknown): unknown {
  if (typeof raw !== "string" || raw === "") return raw;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function positiveIntField(
  record: Record<string, unknown>,
  key: string
): number | undefined {
  const value = record[key];
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function buildBlockedDecision(
  toolName: string,
  parsedArgs: unknown,
  intentMode: string
): OrganizationMutationGateDecision {
  const record =
    typeof parsedArgs === "object" && parsedArgs !== null
      ? (parsedArgs as Record<string, unknown>)
      : {};
  const isForward = toolName === "send_email_forward";
  const draftId = isForward ? positiveIntField(record, "draft_id") : undefined;
  const revisionId = isForward
    ? positiveIntField(record, "revision_id")
    : undefined;
  const reason = isForward
    ? "This forward requires user review before sending. An interactive Forward review card is shown in chat so the user can inspect the email content and click Forward (or pass skip_review=true only when the user explicitly asked to forward without review)."
    : intentMode === "send_now"
      ? "The request to act immediately did not resolve to one unambiguous payload. Present the draft or selection for review and wait for the user's explicit go-ahead."
      : "The user asked for a review/draft rather than immediate action. Present the draft or selection for review and wait for the user's explicit go-ahead.";
  return {
    allowed: false,
    reason,
    payload: {
      success: false,
      organizationGateBlocked: true,
      code: "review_required",
      ...(draftId !== undefined ? { draftId } : {}),
      ...(revisionId !== undefined ? { revisionId } : {}),
    },
  };
}

/**
 * Evaluates the organization mutation gate for `send_email_forward`,
 * `move_email_to_trash`, and `restore_email`.
 *
 * - Honors `skip_review: true` on `send_email_forward` when the user did not
 *   negate sending or explicitly ask for a review/draft first.
 * - Otherwise requires trusted `send_now` intent bound to one unambiguous
 *   payload, or blocks with `review_required` (carrying `draftId`/`revisionId`
 *   for forwards so the chat UI renders the interactive Forward review card).
 */
export async function evaluateOrganizationMutationGate(
  input: OrganizationMutationGateInput
): Promise<OrganizationMutationGateDecision> {
  const userText = prepareTrustedIntentText(input.rawUserText);
  const decision = resolveEmailOrganizationIntent(userText);
  const parsedArgs = parseToolArguments(input.rawArguments);

  const forwardSkipReviewAllowed =
    input.toolName === "send_email_forward" &&
    isModelDeclaredSkipReview(parsedArgs) &&
    canHonorForwardSkipReview(decision);
  if (forwardSkipReviewAllowed) {
    return { allowed: true };
  }

  if (decision.mode === "send_now") {
    const bound = await input.resolvePayloadBinding({
      toolName: input.toolName,
      args: parsedArgs,
      userText,
      conversationId: input.conversationId,
    });
    if (bound) {
      return { allowed: true };
    }
  }

  return buildBlockedDecision(input.toolName, parsedArgs, decision.mode);
}
