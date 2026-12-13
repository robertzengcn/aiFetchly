/**
 * U04 (UCS-13/UCS-14): resolves the ACTUAL effect of a sink tool call —
 * e.g. the recipients and body behind a draft id — so provenance validates
 * what will really execute, not just the raw model-supplied arguments.
 * Resolvers are keyed by registered tool name and fail open (return null)
 * when the referenced record cannot be read.
 */
import { EmailReplyDraftModule } from "@/modules/EmailReplyDraftModule";
import type { TaintIndicators } from "@/entityTypes/untrustedContentTypes";
import { extractIndicatorsFromText } from "@/modules/AIChatTaintModule";

export interface ResolvedToolEffect {
  /** Recipient addresses this call will actually contact. */
  readonly recipients: readonly string[];
  /** Body text the call will actually deliver (used for link/value scans). */
  readonly bodyText?: string;
}

export type ProvenanceEffectResolver = (
  toolName: string,
  args: Record<string, unknown>
) => Promise<ResolvedToolEffect | null>;

function asId(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Registered resolvers per tool name (schema-aware, effect-validating). */
async function resolveEffect(
  toolName: string,
  args: Record<string, unknown>
): Promise<ResolvedToolEffect | null> {
  // send_email_reply / create_email_reply_draft operate on a reply draft:
  // the ACTUAL recipient lives on the draft record, not the call args.
  if (toolName === "send_email_reply" || toolName === "create_email_reply_draft") {
    const draftId = asId(args.draft_id ?? args.message_id);
    if (draftId === null) return null;
    try {
      const draft = await new EmailReplyDraftModule().readAggregate(draftId);
      if (!draft) return null;
      const recipients: string[] = [];
      if (draft.recipientAddress) recipients.push(draft.recipientAddress);
      const bodyText = [draft.bodyText, draft.bodyHtml]
        .filter((part): part is string => typeof part === "string")
        .join("\n");
      return { recipients, bodyText };
    } catch {
      // Fail open: the args-based scan still applies.
      return null;
    }
  }
  return null;
}

/**
 * Combines the resolved effect with the raw args into ONE indicator scan
 * input so the provenance engine sees the union of both surfaces.
 */
export async function resolveEffectIndicators(
  toolName: string,
  args: Record<string, unknown>
): Promise<TaintIndicators> {
  const indicators: TaintIndicators = {
    emails: [],
    domains: [],
    urls: [],
    phones: [],
    paths: [],
  };
  const effect = await resolveEffect(toolName, args);
  const sources: string[] = [];
  if (effect) {
    sources.push(...effect.recipients);
    if (effect.bodyText) sources.push(effect.bodyText);
  }
  const emailArgs = args.emails ?? args.email_content;
  if (typeof emailArgs === "string") sources.push(emailArgs);
  if (Array.isArray(emailArgs)) {
    for (const item of emailArgs) {
      if (typeof item === "string") sources.push(item);
    }
  }
  const extracted = extractIndicatorsFromText(sources.join("\n"));
  indicators.emails.push(...extracted.emails);
  indicators.domains.push(...extracted.domains);
  indicators.urls.push(...extracted.urls);
  indicators.phones.push(...extracted.phones);
  indicators.paths.push(...extracted.paths);
  return indicators;
}
