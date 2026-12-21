# Chat Email Reply Inline Editing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable users to edit the subject and body of an LLM-generated email reply draft inline in the chat review card (`AiChatEmailReplyReviewCard.vue`) before approving and sending, with full revision/review sync, backend status/whitespace guards, i18n, and tests.

**Architecture:** `AiChatEmailReplyReviewCard.vue` adds an inline edit state (`editing`, `saving`, `editSubject`, `editBodyText`, `validationError`) backed by the existing `updateEmailReplyDraft` IPC channel (`email:reply:draft:update`). Saving appends a new immutable revision on the backend, reloads the draft detail, and re-keys `<ReplyDraftReviewCard>` on `currentRevisionId` so human review stays bound to the latest revision. Backend IPC validation rejects whitespace-only inputs and non-editable draft statuses (`sent`, `sending`, `delivery_unknown`, `discarded`).

**Tech Stack:** Vue 3 (`<script setup lang="ts">`), Vuetify (`v-btn`, `v-text-field`, `v-textarea`), vue-i18n, Zod, TypeScript, Vitest + `@vue/test-utils`, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-21-chat-email-reply-edit-design.md`

## Global Constraints
- Never use TypeScript `any`; all functions must have explicit return types.
- All user-facing UI text must have translations in all 6 language files (`en`, `zh`, `es`, `fr`, `de`, `ja`) with English fallback.
- UI changes require Vitest component tests (`yarn test:components`) and E2E spec coverage (`test/e2e/specs/aiChatEmailReplyReview.test.ts`).
- Auto-commit each completed logical unit of work using conventional commits.

## Review Focus
1. **Whitespace-only subject or body:** Saving `"   "` must be blocked in both the UI and Zod IPC schema without sending an invalid request or corrupting the draft.
2. **Stale edit state across draft switch:** Switching `props.draftId` while in edit mode must exit edit mode and clear unsaved fields/validation errors.
3. **Human-review resolution invalidation after edit:** Editing a `requiresHumanReview` draft creates a new `currentRevisionId` and clears `humanReviewResolvedAt`; `<ReplyDraftReviewCard>` must reload via `:key` so the user is not shown a stale "resolved" state.
4. **Concurrent edit vs approve/send:** **Approve and send** must be hidden/disabled while editing or saving; **Edit** must be disabled while sending/saving and hidden once `status === 'sent'`.
5. **Backend status guard:** `EMAIL_REPLY_DRAFT_UPDATE` must reject editing drafts in `sent`, `sending`, `delivery_unknown`, or `discarded` status so an out-of-band update cannot reset a terminal/in-flight draft back to `draft`.

---

### Task 1: Guard `EMAIL_REPLY_DRAFT_UPDATE` against blank content and non-editable draft statuses

**Files:**
- Modify: `src/schemas/ipc/emailReply.ts:34-43`
- Modify: `src/main-process/communication/emailReceive-ipc.ts:427-483`
- Test: `test/vitest/main/ipc/emailReplyDraftUpdate-ipc.test.ts` (Create)

**Interfaces:**
- Consumes: `emailReplyDraftUpdateInputSchema` in `src/schemas/ipc/emailReply.ts`
- Produces: Validated `EMAIL_REPLY_DRAFT_UPDATE` IPC handler rejecting `sent` / `sending` / `delivery_unknown` / `discarded` drafts and whitespace-only `subject` or `bodyText` (trims `subject`).

- [ ] **Step 1: Write the failing test**

Create `test/vitest/main/ipc/emailReplyDraftUpdate-ipc.test.ts` testing:
1. `emailReplyDraftUpdateInputSchema` rejects whitespace-only `subject` and whitespace-only `bodyText`, and trims `subject`.
2. Extracted/invoked `EMAIL_REPLY_DRAFT_UPDATE` handler throws when `existing.status` is `'sent'`, `'sending'`, `'delivery_unknown'`, or `'discarded'`, and succeeds when `existing.status` is `'draft'` or `'approved'`.

- [ ] **Step 2: Run test to verify it fails**

Run: `yarn vitest --config vitest.main.config.mjs run test/vitest/main/ipc/emailReplyDraftUpdate-ipc.test.ts` (or inspect exact vitest config via `scripts/run-main-tests.js`)
Expected: FAIL because schema accepts whitespace-only strings and handler does not reject `sent` status.

- [ ] **Step 3: Implement schema and handler guards**

In `src/schemas/ipc/emailReply.ts`:
- Update `emailReplyDraftUpdateInputSchema`: `subject: z.string().trim().min(1).max(998)` and `bodyText: z.string().refine((v) => v.trim().length > 0, "Reply body cannot be empty")`.

In `src/main-process/communication/emailReceive-ipc.ts`:
- Export or define a small helper `EDITABLE_REPLY_DRAFT_STATUSES = new Set(["draft", "approved", "failed"])` (or check `if (existing.status === "sent" || existing.status === "sending" || existing.status === "delivery_unknown" || existing.status === "discarded")`) and throw `new Error(\`Cannot edit draft in '${existing.status}' state\`)` before calling `materializeRevision1` / `updateBody`.

- [ ] **Step 4: Run test to verify it passes**

Run main vitest test on `emailReplyDraftUpdate-ipc.test.ts`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/schemas/ipc/emailReply.ts src/main-process/communication/emailReceive-ipc.ts test/vitest/main/ipc/emailReplyDraftUpdate-ipc.test.ts
git commit -m "fix: guard email reply draft update against blank content and terminal statuses"
```

---

### Task 2: Add i18n keys for chat email reply editing across all 6 languages

**Files:**
- Modify: `src/views/lang/en.ts`
- Modify: `src/views/lang/zh.ts`
- Modify: `src/views/lang/es.ts`
- Modify: `src/views/lang/fr.ts`
- Modify: `src/views/lang/de.ts`
- Modify: `src/views/lang/ja.ts`

**Interfaces:**
- Produces translation keys under `emailReply`:
  - `chatEdit`: `"Edit"`
  - `chatSave`: `"Save"`
  - `chatSaving`: `"Saving…"`
  - `chatCancel`: `"Cancel"`
  - `chatSubjectLabel`: `"Subject"`
  - `chatBodyLabel`: `"Reply body"`
  - `chatEditValidationError`: `"Subject and reply body cannot be empty."`

- [ ] **Step 1: Add the new keys under `emailReply` in all 6 language files** (`en.ts`, `zh.ts`, `es.ts`, `fr.ts`, `de.ts`, `ja.ts`).

- [ ] **Step 2: Commit**

```bash
git add src/views/lang/en.ts src/views/lang/zh.ts src/views/lang/es.ts src/views/lang/fr.ts src/views/lang/de.ts src/views/lang/ja.ts
git commit -m "feat: add i18n translations for chat email reply editing"
```

---

### Task 3: Add inline edit mode to `AiChatEmailReplyReviewCard.vue` (TDD)

**Files:**
- Modify: `src/views/components/aiChatWorkspace/AiChatEmailReplyReviewCard.vue`
- Modify: `test/vitest/main/components/AiChatEmailReplyReviewCard.test.ts`

**Interfaces:**
- Consumes: `updateEmailReplyDraft`, `getEmailReplyDraft`, `approveEmailReplyDraft`, `sendEmailReply` from `@/views/api/emailreply`
- Produces: Inline edit mode in `AiChatEmailReplyReviewCard.vue` with stable `data-testid` hooks:
  - `email-reply-edit` (Edit button)
  - `email-reply-approve-send` (Approve and send button)
  - `email-reply-subject-input` (Subject `v-text-field`)
  - `email-reply-body-input` (Body `v-textarea`)
  - `email-reply-save` (Save button)
  - `email-reply-cancel` (Cancel button)
  - `email-reply-validation-error` (Validation message)

- [ ] **Step 1: Update & extend `test/vitest/main/components/AiChatEmailReplyReviewCard.test.ts` with failing tests first**

Include stubbing for `VTextField` and `VTextarea` and `ReplyDraftReviewCard` (or keep existing `VBtn` stub and add `VTextField`/`VTextarea`), update existing button clicks to target `[data-testid="email-reply-approve-send"]`, and add tests for:
1. Clicking Edit opens subject & body inputs prefilled with current values, hides Approve and send, and Cancel discards edits without calling `updateEmailReplyDraft`.
2. Editing subject and body and clicking Save calls `updateEmailReplyDraft({ id: 3, subject: 'Updated subject', bodyText: 'Updated body', bodyHtml: null })`, reloads `getEmailReplyDraft(3)`, exits edit mode, and displays updated subject/body (and subsequent Approve and send sends with the new revision).
3. Submitting empty/whitespace-only subject or body shows validation error without calling `updateEmailReplyDraft`.
4. Failed `updateEmailReplyDraft` keeps edit mode open with user's edits intact and displays error alert.
5. Changing `draftId` prop while in edit mode exits edit mode and resets fields.
6. Saving a `requiresHumanReview` draft updates `currentRevisionId` and causes `ReplyDraftReviewCard` to reload (new key/revision).

- [ ] **Step 2: Run component test to verify it fails**

Run: `yarn test:components test/vitest/main/components/AiChatEmailReplyReviewCard.test.ts`
Expected: FAIL because edit controls do not exist yet.

- [ ] **Step 3: Implement inline editing in `src/views/components/aiChatWorkspace/AiChatEmailReplyReviewCard.vue`**

Implement:
- `editing`, `saving`, `editSubject`, `editBodyText`, `validationError` refs.
- `startEdit()`: initializes `editSubject` and `editBodyText` from `draft.value`, clears `error` and `validationError`, sets `editing = true`.
- `cancelEdit()`: clears `editing` and `validationError`.
- `saveEdit()`: validates `editSubject.trim()` and `editBodyText.trim()`, calls `updateEmailReplyDraft({ id, subject: editSubject.trim(), bodyText: editBodyText, bodyHtml: null })`, reloads `getEmailReplyDraft(id)`, exits edit mode on success, sets `error = true` on failure while preserving user edits.
- Reset `editing`, `saving`, `validationError` in `watch(() => props.draftId, ...)`.
- Key `<ReplyDraftReviewCard>` with `:key="`${draftId}-${draft.currentRevisionId ?? 0}`"`.
- Render `Edit` button (`v-if="canEditOrSend && !editing"`), `Save` + `Cancel` buttons in edit mode, and `Approve and send` (`v-if="canEditOrSend && !editing"`).

- [ ] **Step 4: Run component test and full component suite + typecheck**

Run:
- `yarn test:components`
- `yarn tsc-result`
Expected: All component tests pass and TypeScript check is clean.

- [ ] **Step 5: Commit**

```bash
git add src/views/components/aiChatWorkspace/AiChatEmailReplyReviewCard.vue test/vitest/main/components/AiChatEmailReplyReviewCard.test.ts
git commit -m "feat: allow inline editing of email reply subject and body in chat review card"
```

---

### Task 4: Update E2E test and verify full suite

**Files:**
- Modify: `test/e2e/specs/aiChatEmailReplyReview.test.ts`

- [ ] **Step 1: Extend `test/e2e/specs/aiChatEmailReplyReview.test.ts`**

Add an E2E assertion/test (or extend the flow) mocking `email:reply:draft:update` in Electron `ipcMain` to verify:
1. Clicking **Edit** displays subject and body inputs.
2. Updating subject and body and clicking **Save** invokes `email:reply:draft:update`, updates the displayed subject/body with the new revision (`currentRevisionId: 2`), and clicking **Approve and send** sends with the updated revision.

- [ ] **Step 2: Run verification checks**

Run:
- `yarn test:components`
- `yarn vitest --config vitest.main.config.mjs run test/vitest/main/ipc/emailReplyDraftUpdate-ipc.test.ts` (exact main config from `scripts/run-main-tests.js`)
- `yarn tsc-result`
- `yarn build` (or `yarn test:e2e test/e2e/specs/aiChatEmailReplyReview.test.ts`)

- [ ] **Step 3: Commit**

```bash
git add test/e2e/specs/aiChatEmailReplyReview.test.ts docs/superpowers/specs/2026-12-21-chat-email-reply-edit-design.md docs/superpowers/plans/2026-12-21-chat-email-reply-edit.md
git commit -m "test: cover chat email reply inline edit in E2E spec and add design docs"
```
