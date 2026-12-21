import { z } from "zod";
import { lazySchema } from "@/utils/lazySchema";
import { sortBySchema } from "@/schemas/ipc/_shared/pagination";

/** Reply identity profile get. */
export const emailReplyIdentityGetInputSchema = lazySchema(() =>
  z.strictObject({
    emailServiceId: z.number().int().positive("Email service id is required"),
  })
);

/** Reply identity profile upsert. */
export const emailReplyIdentityUpdateInputSchema = lazySchema(() =>
  z.strictObject({
    emailServiceId: z.number().int().positive("Email service id is required"),
    ownerName: z.string().min(1, "Owner name is required"),
    ownerRole: z.string().nullable().optional(),
    companyName: z.string().nullable().optional(),
    preferredTone: z.string().nullable().optional(),
    signature: z.string().nullable().optional(),
    styleNotes: z.string().nullable().optional(),
    forbiddenPhrases: z.array(z.string()).optional(),
    discloseAutomation: z.number().int().min(0).max(1).optional(),
  })
);

/** Reply draft detail. */
export const emailReplyDraftDetailInputSchema = lazySchema(() =>
  z.strictObject({
    id: z.number().int().positive("Draft id is required"),
  })
);

/** Reply draft body edit (user edits an AI-generated draft). */
export const emailReplyDraftUpdateInputSchema = lazySchema(() =>
  z.strictObject({
    id: z.number().int().positive("Draft id is required"),
    subject: z.string().trim().min(1, "Subject cannot be empty").max(998),
    bodyText: z
      .string()
      .min(1, "Reply body cannot be empty")
      .refine((v) => v.trim().length > 0, "Reply body cannot be empty"),
    bodyHtml: z.string().nullable().optional(),
  })
);

/** AI draft generation. AI-gated at the handler boundary. */
export const emailReplyDraftCreateInputSchema = lazySchema(() =>
  z.strictObject({
    messageId: z.number().int().positive("Message id is required"),
    tone: z.string().max(100).optional(),
    goal: z.string().max(1000).optional(),
    extraInstructions: z.string().max(2000).optional(),
    useKnowledgeLibrary: z.boolean().optional(),
    /**
     * Reviewed flag (spec docs/superpowers/specs/2026-10-29-email-reply-reviewed-flag-design.md):
     * true ONLY when the mailbox owner reviewed the message and explicitly
     * asked for the draft. Same semantics as the AI tool's `reviewed`.
     */
    humanReviewed: z.boolean().optional(),
  })
);

/**
 * Confirmed reply send (UI Send button). Accepts BOTH:
 *  - legacy payload { draftId, emailServiceId? } when the v2 flag is off, and
 *  - v2 payload { draftId, approvalToken } when the v2 flag is on.
 * The handler routes based on the flag; v2 ignores emailServiceId entirely
 * (mailbox binding is enforced server-side — FR-017).
 */
export const emailReplySendInputSchema = lazySchema(() =>
  z.object({
    draftId: z.number().int().positive("Draft id is required"),
    emailServiceId: z.number().int().positive().optional(),
    approvalToken: z.string().min(1).optional(),
  })
);

/** Approve the current revision of a draft for sending (reliability v2). */
export const emailReplyDraftApproveInputSchema = lazySchema(() =>
  z.strictObject({
    draftId: z.number().int().positive("Draft id is required"),
  })
);

/**
 * G02: resolve the model's human-review request for the CURRENT revision.
 * Renderer user gesture only — never exposed to AI tools. Revision-bound: the
 * reviewed `revisionId` must equal the draft's current revision, or the call
 * refuses (stale acknowledgment). The model's original reasons stay immutable.
 */
export const emailReplyDraftResolveReviewInputSchema = lazySchema(() =>
  z.strictObject({
    draftId: z.number().int().positive("Draft id is required"),
    revisionId: z.number().int().positive("Revision id is required"),
    note: z.string().max(2000).optional(),
  })
);

/** Read send attempts for a draft (reliability v2 audit / recovery UI). */
export const emailReplySendAttemptDetailInputSchema = lazySchema(() =>
  z.strictObject({
    draftId: z.number().int().positive("Draft id is required"),
  })
);

/** Manually trigger recovery of stale in-flight send attempts. */
export const emailReplyDeliveryReconcileInputSchema = lazySchema(() =>
  z.object({
    ageMs: z.number().int().positive().optional(),
    // Manual per-attempt reconciliation (FR-019, P0.6). When attemptId + action
    // are present, reconcile that one attempt; otherwise run the auto sweep.
    attemptId: z.number().int().positive().optional(),
    action: z
      .enum(["confirm_sent", "confirm_not_sent", "leave_unresolved"])
      .optional(),
    evidence: z.string().max(500).optional(),
    providerMessageId: z.string().max(998).optional(),
  })
);

/** Read the knowledge scope for one mailbox (FR-008, P3.1). */
export const emailReplyKnowledgeScopeGetInputSchema = lazySchema(() =>
  z.strictObject({
    emailServiceId: z.number().int().positive(),
  })
);

/** Upsert the knowledge scope for one mailbox (FR-008, P3.1). */
export const emailReplyKnowledgeScopeUpdateInputSchema = lazySchema(() =>
  z.strictObject({
    emailServiceId: z.number().int().positive(),
    documentIds: z.array(z.number().int().positive()).max(2000),
    tags: z.array(z.string().min(1).max(100)).max(100),
    allowAllDocuments: z.boolean(),
    excludeInactiveDocuments: z.boolean(),
  })
);

/** AI auto-reply audit list. */
export const emailAutoReplyAuditListInputSchema = lazySchema(() =>
  z.strictObject({
    emailServiceId: z.number().int().positive().optional(),
    decisionStatus: z.string().optional(),
    classification: z.string().optional(),
    senderSearch: z.string().optional(),
    dateStart: z.string().optional(),
    dateEnd: z.string().optional(),
    search: z.string().optional(),
    page: z.number().int().nonnegative().optional(),
    size: z.number().int().positive().optional(),
    sortby: sortBySchema().optional(),
  })
);

/** AI auto-reply audit detail. */
export const emailAutoReplyAuditDetailInputSchema = lazySchema(() =>
  z.strictObject({
    id: z.number().int().positive("Audit log id is required"),
  })
);

/**
 * FR-032: diagnostic reply-check IPC channel. Mirrors the
 * `checkEmailRepliedSchema` AI-tool schema — a single `messageId` referencing a
 * stored received message. The handler is AI-gated via `registerAiValidatedHandler`
 * and delegates to `EmailReplyDetectionModule.checkReply` (ordinary cache, no
 * forceRefresh per §7.3).
 */
export const emailReplyCheckRepliedInputSchema = lazySchema(() =>
  z.strictObject({
    messageId: z.number().int().positive("messageId is required"),
  })
);
