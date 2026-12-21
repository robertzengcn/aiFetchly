# Chat Email Reply Inline Editing Design

**Date:** 2026-12-21
**Status:** Approved

## Intent & Why
The chat workspace displays LLM-generated customer email reply drafts in `AiChatEmailReplyReviewCard.vue` before sending, but only offers an **Approve and send** button. Users cannot adjust the subject or body before approving and sending. Enabling inline editing directly inside the chat review card lets users refine the generated reply without leaving the conversation, while preserving the existing revision/approval integrity guarantees.

## Approaches Considered
1. **Inline edit mode inside `AiChatEmailReplyReviewCard.vue` (chosen):** Toggle between the read-only preview (`subject`, `bodyText`) and editable inputs (`v-text-field` for subject, `v-textarea` for body) with **Save** and **Cancel** buttons, keeping `recipientAddress` read-only. Matches `OutboundEmailRecipientDraft.vue` and keeps the chat transcript visible while editing.
2. **Modal edit dialog (`v-dialog`):** Covers the chat thread and adds extra navigation for editing only two fields already visible in the card. Rejected.

## Goals & Non-Goals
- **Goals:**
  - Allow users to edit `subject` and `bodyText` of an editable email reply draft (`status === 'draft' || status === 'approved'`) inside `AiChatEmailReplyReviewCard.vue`.
  - Persist edits through `updateEmailReplyDraft` (`email:reply:draft:update`), creating a new immutable revision (`bodyHtml: null`), reloading the draft, and refreshing `ReplyDraftReviewCard` when `requiresHumanReview` is enabled.
  - Disable/hide **Approve and send** while editing or saving so unpersisted edits or concurrent saves cannot be sent.
  - Guard `email:reply:draft:update` on the backend against non-editable terminal/in-flight statuses (`sent`, `sending`, `delivery_unknown`, `discarded`) and blank/whitespace-only subject or body.
  - Support all 6 UI languages (`en`, `zh`, `es`, `fr`, `de`, `ja`) and add unit + E2E coverage.
- **Non-Goals:**
  - Editing `recipientAddress` (bound to the original inbound email envelope).
  - Rich-text HTML editor for `bodyHtml` (LLM reply drafts use plain text `bodyText` with `bodyHtml: null`).

## Constraints & Architecture
- **Frontend (`src/views/components/aiChatWorkspace/AiChatEmailReplyReviewCard.vue`):**
  - Renders **Edit** button when `draft.status === 'draft' || draft.status === 'approved'` and not editing/busy.
  - In edit mode: shows subject input, multiline body textarea, inline validation error if trimmed subject or body is empty, **Save** (loading/disabled while saving), and **Cancel** (resets form state without saving).
  - Re-keys `<ReplyDraftReviewCard>` by `currentRevisionId` so human-review status and preview reload after a new revision is saved.
  - Resets edit state whenever `props.draftId` changes.
- **Backend (`src/schemas/ipc/emailReply.ts`, `src/main-process/communication/emailReceive-ipc.ts`):**
  - `emailReplyDraftUpdateInputSchema` rejects whitespace-only `subject` and `bodyText`.
  - `EMAIL_REPLY_DRAFT_UPDATE` rejects drafts in `sent`, `sending`, `delivery_unknown`, or `discarded` status before appending a revision.
