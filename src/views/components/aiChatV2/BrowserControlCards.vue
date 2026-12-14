<template>
  <!-- F21: live browser-batch control card. Renders nothing while no
       batch is running (finished batches linger briefly for review). -->
  <BrowserTaskBatchCard
    v-if="activeBatch !== null"
    :batch-id="activeBatch.batchId"
    :tasks="activeBatch.tasks"
    @return-now="onReturnNow"
    @pause="onPause"
    @take-control="onTakeControl"
    @resume="onResume"
    @stop="onStop"
  />

  <!-- B02/A-FR-03: account-picker card (multi-account sign-in).
       Inline at the bottom of the chat — a dialog is teleported out of
       this slot and the user never sees the choice. -->
  <BrowserAccountPickerCard
    v-if="activePickerRequest !== null"
    :site-domain="activePickerRequest.siteDomain"
    :accounts="activePickerRequest.candidates"
    @selected="onAccountPicked"
    @other="onAccountPickerOther"
  />

  <!-- B03/S-FR-04: extra-domain confirmation card (post sign-in).
       Renders the pending proposal of THIS conversation only. -->
  <BrowserSiteConfirmCard
    v-if="activeSiteConfirmRequest !== null"
    :site-id="activeSiteConfirmRequest.siteId"
    :registrable-domain="activeSiteConfirmRequest.registrableDomain"
    :proposed-domains="activeSiteConfirmRequest.proposedDomains"
    @applied="onSiteDomainsApplied"
    @cancelled="onSiteConfirmCancelled"
  />

  <!-- M-FR-04/W08: batch confirmation card. The batch preview of THIS
       conversation only; confirming starts the batch, denying refuses it. -->
  <BrowserBatchConfirmCard
    v-if="activeBatchConfirmRequest !== null"
    :tasks="activeBatchConfirmRequest.tasks"
    @confirmed="onBatchConfirmed"
    @denied="onBatchDenied"
  />

  <!-- Rectangular sign-in cards stay in the chat. Cancel only closes the
       form. A saved card can be opened again to review the site. -->
  <div
    v-for="record in pinnedSignInRecords"
    :key="record.requestId"
    class="browser-sign-in-slot"
    style="margin: 12px 0 16px"
  >
    <button
      type="button"
      class="browser-sign-in-card"
      :class="{ 'browser-sign-in-card--checked': record.status === 'saved' }"
      :data-testid="record.status === 'saved' ? 'browser-sign-in-checked' : 'browser-sign-in-offer'"
      :aria-expanded="formOpenId === record.requestId"
      @click="toggleSignInRecord(record, $event)"
    >
      <span v-if="record.status === 'saved'" class="browser-sign-in-card__mark" aria-hidden="true">✓</span>
      <span class="browser-sign-in-card__title">{{ signInFaceTitle(record) }}</span>
      <span class="browser-sign-in-card__domain">{{ record.siteDomain }}</span>
      <span class="browser-sign-in-card__hint">{{ signInFaceHint(record) }}</span>
    </button>
    <div
      v-show="formOpenId === record.requestId"
      class="browser-sign-in-pop"
      :class="{ 'browser-sign-in-pop--open': formOpenId === record.requestId }"
      data-testid="browser-credential-pop"
      :style="popStyle"
      @click.stop
    >
      <BrowserCredentialCard
        v-if="record.status === 'open'"
        :key="record.requestId"
        :request-id="record.requestId"
        :conversation-id="record.conversationId"
        :site-domain="record.siteDomain"
        :mode="record.mode"
        :prefill-username="record.prefillUsername"
        :reason="record.reason ?? null"
        :password-only="record.passwordOnly"
        @submitted="onCredentialSubmitted"
        @handoff="onCredentialHandoff"
        @cancelled="closeCredentialForm"
        @expired="onCredentialExpired(record.requestId)"
      />
      <BrowserSignInReview v-else :record="record" />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { signInCardRecords, type SignInRecord } from "./signInCardHistory";
import BrowserTaskBatchCard from "./BrowserTaskBatchCard.vue";
import BrowserCredentialCard, {
  type SubmittedCredentialSummary,
} from "./BrowserCredentialCard.vue";
import BrowserSignInReview from "./BrowserSignInReview.vue";
import BrowserAccountPickerCard from "./BrowserAccountPickerCard.vue";
import BrowserSiteConfirmCard from "./BrowserSiteConfirmCard.vue";
import BrowserBatchConfirmCard from "./BrowserBatchConfirmCard.vue";
import {
  browserBatchReturnNow,
  listPendingBrowserCredentials,
  onManagedBrowserBatchEvent,
  onManagedBrowserAccountPickerRequest,
  onManagedBrowserCredentialRequest,
  onManagedBrowserSiteConfirmRequest,
  onManagedBrowserBatchConfirmRequest,
  onManagedBrowserBatchConfirmCancelled,
  pauseBrowserTask,
  resumeBrowserTask,
  stopBrowserTask,
  submitBrowserAccountPicker,
  submitBrowserSiteConfirm,
  submitBrowserBatchConfirm,
  type BrowserBatchEvent,
  type BrowserCredentialRequestEvent,
  type BrowserAccountPickerRequestEvent,
  type BrowserSiteConfirmRequestEvent,
  type BrowserBatchConfirmRequestEvent,
} from "@/views/api/managedBrowser";
import { useI18n } from "vue-i18n";

const { t } = useI18n();

interface BrowserBatchTaskRow {
  taskId: string;
  /** A05/M-FR-08: the LIVE session id when the lane has one. */
  sessionId?: string;
  label: string;
  state:
    | "running"
    | "waiting_for_user"
    | "queued"
    | "paused"
    | "cancelling"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted"
    // W02: partial endings are their own state, never failed.
    | "partial";
  summary?: string;
}

interface BatchState {
  batchId: string;
  conversationId: string;
  tasks: BrowserBatchTaskRow[];
  finishedAt: number | null;
}

// P1/M-FR-08: MULTIPLE batches are retained — starting batch B never
// discards running batch A. The card shows the newest UNFINISHED batch of
// the ACTIVE conversation only (never another chat's rows).
const props = defineProps<{
  conversationId: string | null;
  /** Finished cards render in the transcript instead of staying above the composer. */
  completedInTranscript?: boolean;
}>();
const batches = ref(new Map<string, BatchState>());

const activeBatch = computed<BatchState | null>(() => {
  let newest: BatchState | null = null;
  for (const batch of batches.value.values()) {
    // A missing conversation prop (null/undefined) disables the filter.
    if (props.conversationId != null && batch.conversationId !== props.conversationId) {
      continue;
    }
    if (batch.finishedAt !== null) {
      continue;
    }
    if (newest === null) {
      newest = batch;
    }
  }
  return newest;
});
const finishedBatches = new Map<string, number>();
// B01: pending credential requests are kept PER CONVERSATION — the newest
// request of the active conversation renders; switching chats shows that
// chat's own card, never another conversation's.
const credentialRequests = ref(new Map<string, BrowserCredentialRequestEvent>());
let credentialRevision = 0;

const activeCredentialRequest = computed<BrowserCredentialRequestEvent | null>(() => {
  let newest: BrowserCredentialRequestEvent | null = null;
  for (const request of credentialRequests.value.values()) {
    if (props.conversationId != null && request.conversationId !== props.conversationId) {
      continue;
    }
    newest = request;
  }
  return newest;
});

const SIGN_IN_HISTORY_KEY = "aifetchly.signInCards.v1";
const formOpenId = ref<string | null>(null);
const popStyle = ref<Record<string, string>>({});
const signInHistory = signInCardRecords;

const visibleSignInRecords = computed((): SignInRecord[] =>
  signInHistory.value.filter(
    (row: SignInRecord): boolean =>
      props.conversationId == null || row.conversationId === props.conversationId
  )
);

const pinnedSignInRecords = computed((): SignInRecord[] =>
  visibleSignInRecords.value.filter((row: SignInRecord): boolean =>
    props.completedInTranscript === true ? row.status === "open" : true
  )
);

function isSignInStatus(value: unknown): value is SignInRecord["status"] {
  return value === "open" || value === "saved" || value === "self";
}

function isSignInMode(value: unknown): value is SignInRecord["mode"] {
  return value === "login" || value === "register" || value === "update";
}

function isSignInRecord(value: unknown): value is SignInRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const row = value as Record<string, unknown>;
  return (
    typeof row.requestId === "string" &&
    typeof row.conversationId === "string" &&
    typeof row.siteDomain === "string" &&
    isSignInMode(row.mode) &&
    (row.prefillUsername === null || typeof row.prefillUsername === "string") &&
    (row.submittedUsername === undefined ||
      row.submittedUsername === null ||
      typeof row.submittedUsername === "string") &&
    (row.submittedEmail === undefined ||
      row.submittedEmail === null ||
      typeof row.submittedEmail === "string") &&
    (row.hasSubmittedPassword === undefined ||
      typeof row.hasSubmittedPassword === "boolean") &&
    typeof row.passwordOnly === "boolean" &&
    isSignInStatus(row.status)
  );
}

function storedAnchor(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function transcriptAnchor(): string | null {
  const nodes = document.querySelectorAll(".workspace-transcript [data-message-id]");
  const last = nodes.item(nodes.length - 1);
  if (!(last instanceof Element)) {
    return null;
  }
  return storedAnchor(last.getAttribute("data-message-id"));
}

function anchorForStatus(requestId: string, status: SignInRecord["status"]): string | null {
  if (status === "open") {
    return null;
  }
  const previous = signInHistory.value.find(
    (row: SignInRecord): boolean => row.requestId === requestId
  );
  if (previous && previous.status !== "open" && previous.anchorMessageId) {
    return previous.anchorMessageId;
  }
  return transcriptAnchor();
}

function loadSignInHistory(): void {
  try {
    const raw = sessionStorage.getItem(SIGN_IN_HISTORY_KEY);
    if (raw === null) {
      return;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return;
    }
    const rows: SignInRecord[] = [];
    for (const item of parsed) {
      if (isSignInRecord(item) && item.status !== "open") {
        const stored = item as SignInRecord & { anchorMessageId?: unknown };
        rows.push({
          ...item,
          anchorMessageId: storedAnchor(stored.anchorMessageId),
        });
      }
    }
    signInHistory.value = rows.slice(-20);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.name : "unknown";
    console.log(`[browser-sign-in-card] history skipped reason=${reason}`);
  }
}

function saveSignInHistory(): void {
  const durable = signInHistory.value
    .filter((row: SignInRecord): boolean => row.status !== "open")
    .slice(-20);
  try {
    sessionStorage.setItem(SIGN_IN_HISTORY_KEY, JSON.stringify(durable));
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.name : "unknown";
    console.log(`[browser-sign-in-card] history not stored reason=${reason}`);
  }
}

function upsertSignInRecord(
  request: BrowserCredentialRequestEvent,
  status: SignInRecord["status"],
  submitted?: SubmittedCredentialSummary
): void {
  const next = signInHistory.value.filter(
    (row: SignInRecord): boolean => row.requestId !== request.requestId
  );
  next.push({
    requestId: request.requestId,
    conversationId: request.conversationId,
    siteDomain: request.siteDomain,
    mode: request.mode,
    prefillUsername: request.prefillUsername,
    ...(submitted
      ? {
          submittedUsername: submitted.username,
          submittedEmail: submitted.email || null,
          hasSubmittedPassword: submitted.hasPassword,
        }
      : {}),
    reason: request.reason ?? null,
    passwordOnly: request.passwordOnly,
    status,
    anchorMessageId: anchorForStatus(request.requestId, status),
  });
  signInHistory.value = next.slice(-20);
  saveSignInHistory();
}

function signInFaceTitle(record: SignInRecord): string {
  if (record.mode === "register") {
    return t("browserSignIn.createAccountTitle") || "Create an account";
  }
  return t("browserSignIn.cardTitle") || "Secure credentials store";
}

function signInFaceHint(record: SignInRecord): string {
  if (record.status === "open") {
    return record.reason || t("browserSignIn.openCardHint") || "Username, email, and password";
  }
  const status =
    record.status === "saved"
      ? t("browserSignIn.saved") || "Saved"
      : t("browserSignIn.signMyself") || "I'll sign in myself";
  const review = t("browserSignIn.clickToReview") || "Click to review";
  return `${status}. ${review}`;
}

function clearCredentialRequest(): void {
  formOpenId.value = null;
  const active = activeCredentialRequest.value;
  if (active !== null) {
    credentialRevision++;
    const next = new Map(credentialRequests.value);
    next.delete(active.requestId);
    credentialRequests.value = next;
  }
}

function closeCredentialForm(): void {
  formOpenId.value = null;
}

function placeCredentialPop(anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(Math.max(rect.width, 320), window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  popStyle.value = {
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    bottom: `${Math.round(window.innerHeight - rect.top + 8)}px`,
  };
}

function focusCredentialUsername(): void {
  const field = document.querySelector("[data-testid=credential-username] input");
  const target = field ?? document.querySelector("[data-testid=credential-username]");
  if (target instanceof HTMLElement) {
    target.focus();
  }
}

function toggleSignInRecord(record: SignInRecord, event: MouseEvent): void {
  const opening = formOpenId.value !== record.requestId;
  formOpenId.value = opening ? record.requestId : null;
  if (!opening) {
    return;
  }
  const target = event.currentTarget;
  if (!(target instanceof HTMLElement)) {
    return;
  }
  void nextTick((): void => {
    placeCredentialPop(target);
    if (record.status === "open") {
      focusCredentialUsername();
    }
  });
}

function onCredentialSubmitted(payload?: SubmittedCredentialSummary): void {
  const active = activeCredentialRequest.value;
  if (active !== null) {
    upsertSignInRecord(active, "saved", payload);
  }
  clearCredentialRequest();
}

function onCredentialHandoff(): void {
  const active = activeCredentialRequest.value;
  if (active !== null) {
    upsertSignInRecord(active, "self");
  }
  clearCredentialRequest();
}

function removeOpenSignInRecord(requestId: string): void {
  if (formOpenId.value === requestId) {
    formOpenId.value = null;
  }
  const nextHistory = signInHistory.value.filter(
    (row: SignInRecord): boolean =>
      !(row.requestId === requestId && row.status === "open")
  );
  if (nextHistory.length !== signInHistory.value.length) {
    signInHistory.value = nextHistory;
    saveSignInHistory();
  }
  if (credentialRequests.value.has(requestId)) {
    credentialRevision++;
    const next = new Map(credentialRequests.value);
    next.delete(requestId);
    credentialRequests.value = next;
  }
}

function onCredentialExpired(requestId: string): void {
  removeOpenSignInRecord(requestId);
}

function rememberCredential(request: BrowserCredentialRequestEvent): void {
  upsertSignInRecord(request, "open");
  const next = new Map(credentialRequests.value);
  next.set(request.requestId, request);
  credentialRequests.value = next;
  const visible = props.conversationId;
  const match = visible == null || request.conversationId === visible;
  console.log(
    `[browser-sign-in-card] renderer stored credential requestId=${request.requestId} requestConversation=${request.conversationId} visible=${visible ?? "none"} match=${String(match)} domain=${request.siteDomain} mode=${request.mode}`
  );
}

// B02: pending account-picker requests, kept per conversation like the
// credential cards so switching chats never shows another chat's picker.
const pickerRequests = ref(new Map<string, BrowserAccountPickerRequestEvent>());

const activePickerRequest = computed<BrowserAccountPickerRequestEvent | null>(
  () => {
    let newest: BrowserAccountPickerRequestEvent | null = null;
    for (const request of pickerRequests.value.values()) {
      if (
        props.conversationId != null &&
        request.conversationId !== props.conversationId
      ) {
        continue;
      }
      newest = request;
    }
    return newest;
  }
);

function clearPickerRequest(): void {
  const active = activePickerRequest.value;
  if (active !== null) {
    pickerRequests.value.delete(active.requestId);
  }
}

async function onAccountPicked(accountId: number): Promise<void> {
  const active = activePickerRequest.value;
  if (active === null) {
    return;
  }
  await submitBrowserAccountPicker({
    requestId: active.requestId,
    conversationId: active.conversationId,
    accountId,
    cancelled: false,
  });
  clearPickerRequest();
}

async function onAccountPickerOther(): Promise<void> {
  const active = activePickerRequest.value;
  if (active === null) {
    return;
  }
  // "Use another account": no saved account fits — the in-job wait resolves
  // with accountId null and the sign-in opens the handoff dialog.
  await submitBrowserAccountPicker({
    requestId: active.requestId,
    conversationId: active.conversationId,
    accountId: null,
    cancelled: false,
  });
  clearPickerRequest();
}

// B03: pending extra-domain confirmation proposals, per conversation like
// the other cards.
const siteConfirmRequests = ref(
  new Map<string, BrowserSiteConfirmRequestEvent>()
);

const activeSiteConfirmRequest =
  computed<BrowserSiteConfirmRequestEvent | null>(() => {
    let newest: BrowserSiteConfirmRequestEvent | null = null;
    for (const request of siteConfirmRequests.value.values()) {
      if (
        props.conversationId != null &&
        request.conversationId !== props.conversationId
      ) {
        continue;
      }
      newest = request;
    }
    return newest;
  });

function clearSiteConfirmRequest(): void {
  const active = activeSiteConfirmRequest.value;
  if (active !== null) {
    siteConfirmRequests.value.delete(active.requestId);
  }
}

async function onSiteDomainsApplied(payload: {
  siteId: number;
  domains: string[];
}): Promise<void> {
  const active = activeSiteConfirmRequest.value;
  if (active === null) {
    return;
  }
  await submitBrowserSiteConfirm({
    requestId: active.requestId,
    conversationId: active.conversationId,
    siteId: active.siteId,
    domains: payload.domains,
    cancelled: false,
  });
  clearSiteConfirmRequest();
}

async function onSiteConfirmCancelled(): Promise<void> {
  const active = activeSiteConfirmRequest.value;
  if (active === null) {
    return;
  }
  await submitBrowserSiteConfirm({
    requestId: active.requestId,
    conversationId: active.conversationId,
    siteId: active.siteId,
    domains: [],
    cancelled: true,
  });
  clearSiteConfirmRequest();
}

// M-FR-04/W08: pending batch confirmations, per conversation like the
// other cards. The batch does not start until the user confirms.
const batchConfirmRequests = ref(
  new Map<string, BrowserBatchConfirmRequestEvent>()
);

const activeBatchConfirmRequest =
  computed<BrowserBatchConfirmRequestEvent | null>(() => {
    let newest: BrowserBatchConfirmRequestEvent | null = null;
    for (const request of batchConfirmRequests.value.values()) {
      if (
        props.conversationId != null &&
        request.conversationId !== props.conversationId
      ) {
        continue;
      }
      newest = request;
    }
    return newest;
  });

function clearBatchConfirmRequest(): void {
  const active = activeBatchConfirmRequest.value;
  if (active !== null) {
    batchConfirmRequests.value.delete(active.requestId);
  }
}

async function onBatchConfirmed(): Promise<void> {
  const active = activeBatchConfirmRequest.value;
  if (active === null) {
    return;
  }
  await submitBrowserBatchConfirm({
    requestId: active.requestId,
    conversationId: active.conversationId,
    confirmed: true,
    cancelled: false,
  });
  clearBatchConfirmRequest();
}

async function onBatchDenied(): Promise<void> {
  const active = activeBatchConfirmRequest.value;
  if (active === null) {
    return;
  }
  await submitBrowserBatchConfirm({
    requestId: active.requestId,
    conversationId: active.conversationId,
    confirmed: false,
    cancelled: true,
  });
  clearBatchConfirmRequest();
}

const LABEL_FALLBACK = "Browser task";

function upsertBatchTask(event: BrowserBatchEvent): void {
  const batch = batches.value.get(event.batchId);
  if (!batch || !event.taskId) {
    return;
  }
  const tasks = batch.tasks;
  const existing = tasks.find((task) => task.taskId === event.taskId);
  const row = batchTaskRow(event);
  if (existing) {
    applySparseTaskUpdate(existing, event, row);
    return;
  }
  tasks.push(row);
}

function batchTaskRow(event: BrowserBatchEvent): BrowserBatchTaskRow {
  return {
    taskId: event.taskId ?? "",
    sessionId: event.sessionId,
    label:
      event.label ??
      `${t("browserTasks.taskRunning") || LABEL_FALLBACK} ${event.taskId ?? ""}`,
    state: event.state ?? "running",
    summary: event.summary,
  };
}

function applySparseTaskUpdate(
  existing: BrowserBatchTaskRow,
  event: BrowserBatchEvent,
  row: BrowserBatchTaskRow
): void {
  // R04/M-FR-08: a SPARSE update (a wait-state transition, a queued
  // retry) carries only the changed fields — assigning the whole row
  // cleared the live session and the real label on every partial
  // event that omitted them.
  if (event.sessionId !== undefined) {
    existing.sessionId = event.sessionId;
  }
  if (event.label !== undefined) {
    existing.label = row.label;
  }
  existing.state = row.state;
  if (event.summary !== undefined) {
    existing.summary = event.summary;
  }
}

function applyEvent(event: BrowserBatchEvent): void {
  if (event.phase === "started") {
    finishedBatches.delete(event.batchId);
    batches.value.set(event.batchId, {
      batchId: event.batchId,
      conversationId: event.conversationId,
      tasks: [],
      finishedAt: null,
    });
    return;
  }
  if (event.phase === "task") {
    upsertBatchTask(event);
    return;
  }
  if (event.phase === "finished" && batches.value.has(event.batchId)) {
    const batch = batches.value.get(event.batchId)!;
    batch.finishedAt = Date.now();
    finishedBatches.set(event.batchId, Date.now());
  }
}

let unsubscribe: (() => void) | null = null;
let unsubscribeCredential: (() => void) | null = null;
let unsubscribePicker: (() => void) | null = null;
let unsubscribeSiteConfirm: (() => void) | null = null;
let unsubscribeBatchConfirm: (() => void) | null = null;
// R07/M-FR-04: cards retired WITHOUT a user decision (parent Stop, TTL).
let unsubscribeBatchConfirmCancelled: (() => void) | null = null;
let pruneTimer: number | null = null;

onMounted(() => {
  loadSignInHistory();
  unsubscribe = onManagedBrowserBatchEvent(applyEvent);
  unsubscribeCredential = onManagedBrowserCredentialRequest(
    (request) => {
      // B01: requests arrive with their owner conversation; keep every
      // pending request so a second conversation's card does not clobber
      // this one. The main-process TTL resolves the wait after 10 minutes.
      if (request.conversationId === props.conversationId) credentialRevision++;
      rememberCredential(request);
    }
  );
  watch(activeCredentialRequest, (request) => {
    if (request === null) return;
    const visible = props.conversationId ?? "none";
    console.log(
      `[browser-sign-in-card] showing credential card requestId=${request.requestId} requestConversation=${request.conversationId} visible=${visible} domain=${request.siteDomain}`
    );
    void nextTick(() => {
      const card = document.querySelector("[data-testid=browser-sign-in-offer]");
      if (card instanceof HTMLElement && typeof card.scrollIntoView === "function") {
        card.scrollIntoView({ block: "nearest" });
      }
    });
  });
  watch(() => props.conversationId, async (conversationId): Promise<void> => {
    const revision = ++credentialRevision;
    console.log(
      `[browser-sign-in-card] pull pending visible=${conversationId ?? "none"}`
    );
    if (!conversationId) return;
    const pending = await listPendingBrowserCredentials(conversationId).catch(
      (error: unknown) => {
        const message = error instanceof Error ? error.message : "list failed";
        console.log(
          `[browser-sign-in-card] pull failed visible=${conversationId} error=${message}`
        );
        return null;
      }
    );
    if (!Array.isArray(pending) || revision !== credentialRevision) {
      console.log(
        `[browser-sign-in-card] pull ignored visible=${conversationId} array=${String(Array.isArray(pending))} revision=${revision} current=${credentialRevision}`
      );
      return;
    }
    console.log(
      `[browser-sign-in-card] pull result visible=${conversationId} count=${pending.length}`
    );
    const next = new Map(credentialRequests.value);
    for (const [id, request] of next) {
      if (request.conversationId === conversationId) next.delete(id);
    }
    const pendingIds = new Set<string>();
    for (const request of pending) {
      if (request.conversationId === conversationId) {
        pendingIds.add(request.requestId);
        next.set(request.requestId, request);
        upsertSignInRecord(request, "open");
      }
    }
    const staleOpen = signInHistory.value.filter(
      (row: SignInRecord): boolean =>
        row.conversationId === conversationId &&
        row.status === "open" &&
        !pendingIds.has(row.requestId)
    );
    if (staleOpen.length > 0) {
      const staleIds = new Set(staleOpen.map((row: SignInRecord) => row.requestId));
      if (formOpenId.value !== null && staleIds.has(formOpenId.value)) {
        formOpenId.value = null;
      }
      signInHistory.value = signInHistory.value.filter(
        (row: SignInRecord): boolean => !staleIds.has(row.requestId)
      );
      saveSignInHistory();
    }
    credentialRequests.value = next;
  }, { immediate: true });
  unsubscribePicker = onManagedBrowserAccountPickerRequest((request) => {
    pickerRequests.value.set(request.requestId, request);
  });
  unsubscribeSiteConfirm = onManagedBrowserSiteConfirmRequest((request) => {
    siteConfirmRequests.value.set(request.requestId, request);
  });
  unsubscribeBatchConfirm = onManagedBrowserBatchConfirmRequest((request) => {
    batchConfirmRequests.value.set(request.requestId, request);
  });
  unsubscribeBatchConfirmCancelled = onManagedBrowserBatchConfirmCancelled(
    (event) => {
      // R07: the main process retired the request (parent Stop / TTL) —
      // the card disappears immediately instead of a stray submit hitting
      // an already-consumed request.
      batchConfirmRequests.value.delete(event.requestId);
    }
  );
  pruneTimer = window.setInterval(() => {
    // Finished batches linger 30s for review, then the card disappears.
    for (const [batchId, finishedAt] of finishedBatches) {
      if (Date.now() - finishedAt > 30_000) {
        finishedBatches.delete(batchId);
        batches.value.delete(batchId);
      }
    }
    // B01: drop credential cards past the main-process TTL (10 min) so a
    // dead request never lingers in the UI.
    for (const [requestId, request] of [...credentialRequests.value]) {
      if (Date.now() - request.createdAt > 10 * 60_000) {
        removeOpenSignInRecord(requestId);
      }
    }
    // B02: same TTL sweep for account pickers.
    for (const [requestId, request] of pickerRequests.value) {
      if (Date.now() - request.createdAt > 10 * 60_000) {
        pickerRequests.value.delete(requestId);
      }
    }
    // B03: same TTL sweep for site-confirm proposals.
    for (const [requestId, request] of siteConfirmRequests.value) {
      if (Date.now() - request.createdAt > 10 * 60_000) {
        siteConfirmRequests.value.delete(requestId);
      }
    }
    // W08: same TTL sweep for batch confirmations.
    for (const [requestId, request] of batchConfirmRequests.value) {
      if (Date.now() - request.createdAt > 10 * 60_000) {
        batchConfirmRequests.value.delete(requestId);
      }
    }
  }, 5_000);
});

onBeforeUnmount(() => {
  credentialRevision++;
  unsubscribe?.();
  unsubscribeCredential?.();
  unsubscribePicker?.();
  unsubscribeSiteConfirm?.();
  unsubscribeBatchConfirm?.();
  unsubscribeBatchConfirmCancelled?.();
  if (pruneTimer !== null) {
    window.clearInterval(pruneTimer);
  }
});

/**
 * R04/M-FR-07: a FAILED control IPC is never silently swallowed — the
 * row's summary carries the refusal so the user sees the control did
 * NOT happen (previously `{ ok: false }` resolved to nothing visible).
 */
function noteControlFailure(taskId: string | undefined, reason: string): void {
  if (!taskId) {
    return;
  }
  for (const batch of batches.value.values()) {
    const row = batch.tasks.find((task) => task.taskId === taskId);
    if (row) {
      row.summary = `${reason} (control refused)`;
      return;
    }
  }
}

async function onReturnNow(batchId: string): Promise<void> {
  const result = await browserBatchReturnNow({ batchId });
  if (!result.ok) {
    console.warn("[browser-cards] return-now refused:", result);
  }
}

async function onPause(payload: { taskId: string; sessionId?: string }): Promise<void> {
  const result = await pauseBrowserTask(payload);
  if (!result.ok) {
    noteControlFailure(payload.taskId, result.reason ?? "pause failed");
  }
}

// B13/C-FR-04: Take control routes through the SAME pause-or-take-control
// handler (both layers: session user-control + loop control gate).
async function onTakeControl(payload: { taskId: string; sessionId?: string }): Promise<void> {
  const result = await pauseBrowserTask(payload);
  if (!result.ok) {
    noteControlFailure(payload.taskId, result.reason ?? "take control failed");
  }
}

async function onResume(payload: {
  taskId: string;
  sessionId?: string;
  instructions?: string;
}): Promise<void> {
  const result = await resumeBrowserTask(payload);
  if (!result.ok) {
    noteControlFailure(payload.taskId, result.reason ?? "resume failed");
  }
}

async function onStop(payload: { taskId: string; sessionId?: string }): Promise<void> {
  const result = await stopBrowserTask(payload);
  if (!result.ok) {
    noteControlFailure(payload.taskId, result.reason ?? "stop failed");
  }
}
</script>

<style scoped>
.browser-sign-in-slot {
  position: relative;
}

.browser-sign-in-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  width: min(100%, 360px);
  min-height: 84px;
  margin: 0;
  padding: 12px 14px;
  border: 1px solid rgba(var(--v-theme-primary), 0.55);
  border-radius: 12px;
  background: rgba(var(--v-theme-primary), 0.08);
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.browser-sign-in-card__title {
  font-size: 14px;
  font-weight: 650;
  line-height: 1.3;
}

.browser-sign-in-card__domain {
  font-size: 13px;
  font-weight: 600;
}

.browser-sign-in-card__hint {
  font-size: 12px;
  line-height: 1.3;
  opacity: 0.8;
}

.browser-sign-in-card--checked {
  border-color: rgba(var(--v-theme-success), 0.75);
  background: rgba(var(--v-theme-success), 0.14);
}

.browser-sign-in-card__mark {
  color: rgb(var(--v-theme-success));
  font-weight: 700;
}

.browser-sign-in-review {
  padding: 10px 12px;
  font-size: 13px;
}

.browser-sign-in-review__domain {
  margin: 0 0 4px;
  font-weight: 650;
}

.browser-sign-in-review__user {
  margin: 0 0 4px;
}

.browser-sign-in-pop {
  position: fixed;
  z-index: 24;
  max-height: min(420px, 62vh);
  overflow: auto;
  padding: 4px;
  border: 1px solid rgba(var(--v-theme-primary), 0.4);
  border-radius: 10px;
  background: rgb(var(--v-theme-surface));
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
}
</style>
