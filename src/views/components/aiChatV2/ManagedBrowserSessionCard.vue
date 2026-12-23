<template>
  <div
    v-if="status"
    class="mb-session-card"
    :class="{ 'mb-session-card--folded': !detailsOpen }"
    data-testid="mb-session-card"
    style="margin: 8px 0 12px"
  >
    <button
      type="button"
      class="mb-session-card__header"
      data-testid="mb-session-fold"
      :aria-expanded="detailsOpen"
      :title="detailsOpen ? t('managedBrowser.fold') : t('managedBrowser.unfold')"
      @click="toggleSessionDetails"
    >
      <v-icon size="small" aria-hidden="true">mdi-monitor</v-icon>
      <span class="mb-session-card__account" data-testid="mb-session-account">
        {{ status.accountLabel }}
      </span>
      <span v-show="detailsOpen" class="mb-session-card__platform">{{
        status.platformLabel || t("managedBrowser.platform_fallback")
      }}</span>
      <span
        v-if="status.proxyActive"
        v-show="detailsOpen"
        class="mb-session-card__proxy"
        data-testid="mb-session-proxy"
      >
        <v-icon size="x-small" aria-hidden="true">mdi-shield-outline</v-icon>
        {{
          status.proxyHostLabel
            ? `${t("managedBrowser.proxy_active")} · ${status.proxyHostLabel}${
                status.proxyCountry ? ` (${status.proxyCountry})` : ""
              }`
            : t("managedBrowser.proxy_active")
        }}
      </span>
      <span
        v-if="!status.proxyActive"
        v-show="detailsOpen"
        class="mb-session-card__proxy mb-session-card__proxy--direct"
        data-testid="mb-session-direct"
      >
        {{ t("managedBrowser.direct_traffic") }}
      </span>
      <span
        class="mb-session-card__state"
        data-testid="mb-session-state"
        :class="`mb-session-card__state--${stateTone}`"
      >
        <v-icon size="x-small" aria-hidden="true">{{ stateIcon }}</v-icon>
        {{ t(`managedBrowser.states.${status.state}`) || status.state }}
      </span>
      <span
        v-show="detailsOpen"
        class="mb-session-card__scope"
        data-testid="mb-session-scope"
        :title="t('managedBrowser.scope_global_hint') || ''"
      >
        <v-icon size="x-small" aria-hidden="true">mdi-earth</v-icon>
        {{ t("managedBrowser.scope_global") || "Shared browser" }}
      </span>
      <span
        v-if="elapsedLabel"
        v-show="detailsOpen"
        class="mb-session-card__elapsed"
        data-testid="mb-session-header-elapsed"
      >
        {{ elapsedLabel }}
      </span>
      <v-icon size="small" class="mb-session-card__fold" aria-hidden="true">
        {{ detailsOpen ? "mdi-chevron-up" : "mdi-chevron-down" }}
      </v-icon>
    </button>

    <div
      class="mb-session-card__body"
      data-testid="mb-session-details"
      :hidden="!detailsOpen"
    >
    <div v-if="status.currentOrigin" class="mb-session-card__origin">
      <v-icon size="x-small" aria-hidden="true">mdi-web</v-icon>
      <span data-testid="mb-session-origin">{{ status.currentOrigin }}</span>
    </div>

    <div
      v-if="status.lastErrorCode"
      class="mb-session-card__error"
      data-testid="mb-session-error"
    >
      <v-icon size="x-small" aria-hidden="true">mdi-alert-circle-outline</v-icon>
      {{
        t(`managedBrowser.errors.${status.lastErrorCode}`) ||
        status.lastErrorCode
      }}
    </div>

    <div class="mb-session-card__controls">
      <template v-if="stateIsHandoffLike">
        <v-btn
          size="small"
          color="primary"
          data-testid="mb-btn-verify-login"
          :disabled="busy"
          @click="onVerifyLogin"
        >
          {{ t("managedBrowser.controls.verify_login") }}
        </v-btn>
        <v-btn
          size="small"
          variant="text"
          data-testid="mb-btn-resume"
          :disabled="busy"
          @click="onResume"
        >
          {{ t("managedBrowser.controls.resume") }}
        </v-btn>
        <v-btn
          size="small"
          variant="text"
          data-testid="mb-btn-extend"
          :disabled="busy"
          @click="onExtend"
        >
          {{ t("managedBrowser.controls.extend") }}
        </v-btn>
      </template>
      <template v-else>
        <!-- R01/C-FR-10: the user EXPLICITLY requests focus — the only
             sanctioned bringToFront path. -->
        <v-btn
          size="small"
          variant="tonal"
          data-testid="mb-btn-open-browser"
          :disabled="busy || !status.sessionId"
          @click="onOpenBrowser"
        >
          {{ t("managedBrowser.controls.open_browser") || "Open browser" }}
        </v-btn>
        <!-- R06/C-FR-10: a queued handoff badge — this card's dialog is
             waiting while another task's dialog is up. -->
        <v-chip
          v-if="stateIsHandoffLike && !handoffDialogOpen && waitingCount > 0"
          size="small"
          color="warning"
          variant="tonal"
          data-testid="mb-handoff-queue-badge"
        >
          {{
            t("managedBrowser.controls.handoff_queue_badge") ||
            `${waitingCount} task(s) need you`
          }}
        </v-chip>
        <v-btn
          size="small"
          variant="tonal"
          data-testid="mb-btn-pause-ai"
          :disabled="busy"
          @click="onPauseAi"
        >
          {{ t("managedBrowser.controls.pause_ai") }}
        </v-btn>
        <v-btn
          size="small"
          variant="tonal"
          data-testid="mb-btn-takeover"
          :disabled="busy"
          @click="onTakeOver"
        >
          {{ t("managedBrowser.controls.take_over") }}
        </v-btn>
      </template>
      <v-spacer />
      <v-btn
        size="small"
        variant="text"
        color="error"
        data-testid="mb-btn-stop"
        :disabled="busy"
        @click="onStop"
      >
        {{ t("managedBrowser.controls.stop") }}
      </v-btn>
    </div>

    <div
      v-if="progressLine"
      class="mb-session-card__progress"
      data-testid="mb-session-progress"
    >
      <v-icon size="x-small" aria-hidden="true">mdi-progress-clock</v-icon>
      {{ progressLine }}
      <span
        v-if="elapsedLabel"
        class="mb-session-card__elapsed"
        data-testid="mb-session-elapsed"
      >
        · {{ elapsedLabel }}
      </span>
    </div>

    <ul
      v-if="recentNotices.length > 0"
      class="mb-session-card__notices"
      data-testid="mb-session-notices"
    >
      <li
        v-for="notice in recentNotices"
        :key="notice.eventId"
        :class="`mb-session-card__notice--${notice.severity}`"
      >
        <!-- W06/M-FR-08: the notice NAMES the owning task when known. -->
        {{ notice.taskLabel ? `${notice.taskLabel} · ` : '' }}{{ t(`managedBrowser.notices.${notice.type}`) || notice.type }}
      </li>
    </ul>

    <div v-if="screenshotUrl" class="mb-session-card__shot">
      <img
        :src="screenshotUrl"
        :alt="t('managedBrowser.screenshot.alt')"
        data-testid="mb-session-screenshot"
      />
    </div>
    <div class="mb-session-card__controls mb-session-card__controls--secondary">
      <v-btn
        size="x-small"
        variant="text"
        data-testid="mb-btn-screenshot"
        :disabled="busy || screenshotDenied"
        @click="onCaptureScreenshot"
      >
        {{ t("managedBrowser.screenshot.capture") }}
      </v-btn>
    </div>
    </div>

    <v-dialog
      :model-value="approvalRequest !== null"
      max-width="480"
      persistent
    >
      <v-card v-if="approvalRequest" data-testid="mb-approval-dialog">
        <v-card-title>
          {{ t("managedBrowser.approval.title") }}
        </v-card-title>
        <v-card-text>
          <p class="text-body-2 mb-2">
            {{ t("managedBrowser.approval.body") }}
          </p>
          <p class="text-body-2 mb-0">
            <strong>{{ approvalRequest.contentSummary }}</strong>
          </p>
        </v-card-text>
        <v-card-actions class="flex-wrap ga-1">
          <v-btn
            data-testid="mb-approval-allow"
            color="primary"
            variant="outlined"
            :disabled="busy"
            @click="onApprovalDecision('approve')"
          >
            {{ t("managedBrowser.approval.allow") }}
          </v-btn>
          <v-btn
            data-testid="mb-approval-always-allow"
            color="primary"
            variant="flat"
            :disabled="busy"
            @click="onApprovalDecision('always_allow')"
          >
            {{ t("managedBrowser.approval.always_allow") || "Always allow" }}
          </v-btn>
          <v-spacer />
          <v-btn
            data-testid="mb-approval-deny"
            variant="text"
            :disabled="busy"
            @click="onApprovalDecision('deny')"
          >
            {{ t("managedBrowser.approval.deny") }}
          </v-btn>
        </v-card-actions>
      </v-card>
    </v-dialog>

    <ManagedBrowserHandoffDialog
      :model-value="handoffDialogOpen"
      :status="status"
      :busy="busy"
      @update:model-value="onHandoffDialogVisibility"
      @verify="onVerifyLogin"
      @extend="onExtend"
      @cancel="onCancelTask"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useHandoffDialogQueue } from "@/views/components/aiChatV2/handoffDialogQueue";
import ManagedBrowserHandoffDialog from "@/views/components/aiChatV2/ManagedBrowserHandoffDialog.vue";
import {
  approveBrowserAction,
  extendHandoff,
  listActiveSessions,
  onManagedBrowserApprovalRequired,
  onManagedBrowserChatNotice,
  onManagedBrowserProgress,
  onManagedBrowserStatusChanged,
  requestHandoff,
  resumeAfterHandoff,
  stopManagedBrowser,
  verifyManualLogin,
} from "@/views/api/managedBrowser";
import { MANAGED_BROWSER_TIMEOUTS } from "@/config/managedBrowser";
import type { SafeManagedBrowserStatus } from "@/entityTypes/managedBrowserTypes";

/**
 * Managed-browser session card (design §22.2, FR-P0-009/013/016). Self-
 * contained: loads the active session (P0 global limit = 1), subscribes to
 * status events, and renders state + controls. No cookie values, paths, or
 * URLs beyond the current page origin ever appear on this card.
 */

const TERMINAL_STATES = new Set(["stopped", "failed"]);

/** States where nothing identifiable may be captured (matches the module gate). */
const SENSITIVE_STATES = new Set([
  "handoff",
  "user_login_in_progress",
  "verifying_manual_login",
  "login_required",
  "challenge_detected",
  "challenge_resolving",
]);

const { t } = useI18n();

const status = ref<SafeManagedBrowserStatus | null>(null);
const detailsOpen = ref(false);
const busy = ref(false);

function toggleSessionDetails(): void {
  detailsOpen.value = !detailsOpen.value;
}
const handoffDialogOpen = ref(false);
// R06/C-FR-10: ONE handoff dialog across ALL cards — the others badge.
const {
  claim: claimHandoffDialog,
  release: releaseHandoffDialog,
  waitingCount,
  onPromoted,
} = useHandoffDialogQueue();
/** R06: the session THIS card holds the dialog slot for (precise release). */
const claimedSessionId = ref<string | null>(null);
/**
 * C04/C-FR-10: the queue PROMOTES this card — the handoff dialog opens
 * the moment the slot is handed over (the previous holder released or
 * ended), without waiting for a status refresh that may never come. The
 * listener dies with the component.
 */
const releasePromotionListener = onPromoted("*", (sessionId: string) => {
  if (
    status.value?.sessionId === sessionId &&
    stateIsHandoffLike.value &&
    !handoffDismissed.value
  ) {
    handoffDialogOpen.value = true;
    claimedSessionId.value = sessionId;
  }
});
onBeforeUnmount(releasePromotionListener);
/**
 * Sticky dismiss (FR-HANDOFF-CLOSE): when the user closes the handoff dialog
 * while the session stays in a handoff/login state, the periodic handoff
 * status refreshes must not reopen it — the session card keeps all of the
 * receipt controls (verify / resume / extend / stop). The flag resets as
 * soon as the session leaves the handoff states or ends.
 */
const handoffDismissed = ref(false);
/**
 * R8 P2-6: sessions this card has seen go away — terminal status events and
 * local stop clicks both land here. A late non-terminal status for one of
 * them must never resurrect the card ("stopped stays empty until
 * listActiveSessions or a new start says otherwise").
 */
const stoppedSessionIds = new Set<string>();
const recentNotices = ref<
  Array<{
    readonly eventId: string;
    readonly type: string;
    readonly severity: string;
    readonly taskLabel: string | null;
  }>
>([]);
const progressLine = ref<string | null>(null);
const approvalRequest = ref<{
  readonly sessionId: string;
  readonly requestId: string;
  readonly programDigest: string | null;
  readonly pageRevision: number | null;
  readonly riskClass: string;
  readonly contentSummary: string | null;
} | null>(null);
/** First-seen timestamp for the local elapsed display (GAP-08). */
const firstSeenAt = ref<number | null>(null);
const nowTick = ref(Date.now());
let unsubscribeStatus: (() => void) | null = null;
let unsubscribeNotices: (() => void) | null = null;
let unsubscribeProgress: (() => void) | null = null;
let unsubscribeApprovals: (() => void) | null = null;
let elapsedTicker: ReturnType<typeof setInterval> | null = null;
/** Ephemeral latest screenshot (object URL, revoked on replace/exit). */
const screenshotUrl = ref<string | null>(null);
const screenshotDenied = ref(false);
let screenshotObjectUrl: string | null = null;

function clearScreenshot(): void {
  if (screenshotObjectUrl) {
    URL.revokeObjectURL(screenshotObjectUrl);
    screenshotObjectUrl = null;
  }
  screenshotUrl.value = null;
}

/** Decode a raw or data-URL base64 payload. Invalid input returns null. */
function bytesFromBase64(value: string): Uint8Array<ArrayBuffer> | null {
  const payload = value.replace(/^data:[^;]+;base64,/i, "").replace(/\s+/g, "");
  if (payload.length === 0 || payload.length % 4 !== 0) {
    return null;
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) {
    return null;
  }
  try {
    const binary = atob(payload);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch (_error: unknown) {
    return null;
  }
}

async function onCaptureScreenshot(): Promise<void> {
  const current = status.value;
  if (!current) {
    return;
  }
  await run(async () => {
    const { captureSessionScreenshot } = await import(
      "@/views/api/managedBrowser"
    );
    const shot = await captureSessionScreenshot({
      session_id: current.sessionId,
    });
    const bytes = bytesFromBase64(shot.base64);
    if (bytes === null) {
      clearScreenshot();
      screenshotDenied.value = true;
      return;
    }
    clearScreenshot();
    const blob = new Blob([bytes], { type: shot.mimeType });
    screenshotObjectUrl = URL.createObjectURL(blob);
    screenshotUrl.value = screenshotObjectUrl;
    screenshotDenied.value = false;
  }).catch(() => {
    // Sensitive states (handoff/login/challenge) deny capture — hide the
    // control until the session leaves them. run() already swallowed the
    // error, so this only covers a rejection from run itself.
    screenshotDenied.value = true;
  });
}

const stateIsHandoffLike = computed(() => {
  const state = status.value?.state;
  return state === "handoff" || state === "user_login_in_progress";
});

const stateTone = computed<"ok" | "warn" | "busy" | "error">(() => {
  switch (status.value?.state) {
    case "ready":
    case "running":
      return "ok";
    case "handoff":
    case "user_login_in_progress":
    case "login_required":
    case "challenge_detected":
    case "awaiting_approval":
      return "warn";
    case "starting":
    case "validating_fingerprint":
    case "applying_session":
    case "verifying_login":
    case "verifying_manual_login":
    case "challenge_resolving":
    case "stopping":
      return "busy";
    default:
      return "error";
  }
});

const stateIcon = computed(() => {
  switch (stateTone.value) {
    case "ok":
      return "mdi-check-circle-outline";
    case "warn":
      return "mdi-hand-back-right";
    case "busy":
      return "mdi-progress-clock";
    default:
      return "mdi-close-circle-outline";
  }
});

function releaseClaimedHandoff(sessionId: string): void {
  if (claimedSessionId.value !== sessionId) {
    return;
  }
  releaseHandoffDialog(sessionId);
  claimedSessionId.value = null;
}

function clearDisplayedSession(): void {
  status.value = null;
  handoffDialogOpen.value = false;
  handoffDismissed.value = false;
  approvalRequest.value = null;
  progressLine.value = null;
  firstSeenAt.value = null;
  clearScreenshot();
}

function retireDisplayedSession(next: SafeManagedBrowserStatus | null): void {
  if (next?.sessionId) {
    stoppedSessionIds.add(next.sessionId);
    // A terminal status releases the handoff dialog slot so the next
    // task's dialog is not blocked by a dismissed claim.
    releaseClaimedHandoff(next.sessionId);
    // A sibling session's terminal event must not clear this card.
    if (
      status.value !== null &&
      status.value.sessionId !== next.sessionId
    ) {
      return;
    }
  }
  clearDisplayedSession();
}

function isEventForDisplayedSession(next: SafeManagedBrowserStatus): boolean {
  if (stoppedSessionIds.has(next.sessionId)) {
    return false;
  }
  return status.value === null || status.value.sessionId === next.sessionId;
}

function syncHandoffDialog(next: SafeManagedBrowserStatus): void {
  if (!stateIsHandoffLike.value) {
    handoffDismissed.value = false;
    handoffDialogOpen.value = false;
    if (claimedSessionId.value !== null) {
      releaseClaimedHandoff(claimedSessionId.value);
    }
    return;
  }
  // Only one dialog app-wide. A card that cannot claim the slot keeps
  // its receipt controls and shows the waiting badge.
  const canOpen =
    !handoffDismissed.value && claimHandoffDialog(next.sessionId);
  claimedSessionId.value = canOpen ? next.sessionId : claimedSessionId.value;
  handoffDialogOpen.value = canOpen;
  clearScreenshot();
  screenshotDenied.value = true;
}

function applyStatus(next: SafeManagedBrowserStatus | null): void {
  if (!next || TERMINAL_STATES.has(next.state)) {
    retireDisplayedSession(next);
    return;
  }
  if (!isEventForDisplayedSession(next)) {
    return;
  }
  status.value = next;
  syncHandoffDialog(next);
  if (!SENSITIVE_STATES.has(next.state)) {
    screenshotDenied.value = false;
  }
}

async function run(action: () => Promise<unknown>): Promise<void> {
  if (busy.value) {
    return;
  }
  busy.value = true;
  try {
    await action();
  } catch (error) {
    // Error codes only; the API layer throws the safe reason code.
    console.error("[ManagedBrowserSessionCard] action failed:", error);
  } finally {
    busy.value = false;
  }
}

// R01/C-FR-10: the user requested focus — the only sanctioned path.
async function onOpenBrowser(): Promise<void> {
  const current = status.value;
  if (!current) {
    return;
  }
  await run(async () => {
    const { focusBrowserWindow } = await import("@/views/api/managedBrowser");
    const outcome = await focusBrowserWindow({
      taskId: current.sessionId,
      sessionId: current.sessionId,
    });
    if (!outcome.ok) {
      // An honest failure: the window could not be raised.
      progressLine.value =
        outcome.reason === "focus_failed"
          ? "window not focusable"
          : (outcome.reason ?? "window not focusable");
    }
  });
}

async function onPauseAi(): Promise<void> {
  const current = status.value;
  if (!current) {
    return;
  }
  // Pause AI: cancel the in-flight request but KEEP the session alive —
  // the user can resume or take over without a browser restart.
  await run(async () => {
    const { cancelActiveBrowserRequest } = await import(
      "@/views/api/managedBrowser"
    );
    await cancelActiveBrowserRequest(current.sessionId);
    progressLine.value = null;
  });
}

function onTakeOver(): void {
  const current = status.value;
  if (!current) {
    return;
  }
  void run(async () => {
    applyStatus(await requestHandoff(current.sessionId));
  });
}

/**
 * Handoff dialog visibility (FR-HANDOFF-CLOSE): a close while the session
 * remains in a handoff/login state is sticky — the periodic handoff status
 * events must not reopen the dialog the user just closed.
 */
function onHandoffDialogVisibility(value: boolean): void {
  handoffDialogOpen.value = value;
  if (!value && stateIsHandoffLike.value) {
    handoffDismissed.value = true;
    // R06: a dismissed dialog frees the slot for the next waiting task.
    if (claimedSessionId.value !== null) {
      releaseHandoffDialog(claimedSessionId.value);
      claimedSessionId.value = null;
    }
  }
}

function onVerifyLogin(): void {
  const current = status.value;
  if (!current) {
    return;
  }
  void run(async () => {
    applyStatus(await verifyManualLogin(current.sessionId));
  });
}

function onResume(): void {
  const current = status.value;
  if (!current) {
    return;
  }
  void run(async () => {
    applyStatus(await resumeAfterHandoff(current.sessionId));
  });
}

function onExtend(): void {
  const current = status.value;
  if (!current) {
    return;
  }
  const extendMinutes = Math.max(
    1,
    Math.floor(MANAGED_BROWSER_TIMEOUTS.manualLoginHandoffMs / 60_000)
  );
  void run(async () => {
    applyStatus(await extendHandoff(current.sessionId, extendMinutes));
  });
}

function onStop(): void {
  const current = status.value;
  if (!current) {
    return;
  }
  void run(async () => {
    await stopManagedBrowser(current.sessionId, "user_stop");
    stoppedSessionIds.add(current.sessionId);
    applyStatus(null);
  });
}

function onCancelTask(): void {
  const current = status.value;
  if (!current) {
    return;
  }
  handoffDialogOpen.value = false;
  void run(async () => {
    await stopManagedBrowser(current.sessionId, "cancelled");
    stoppedSessionIds.add(current.sessionId);
    applyStatus(null);
  });
}

const elapsedLabel = computed(() => {
  const started = firstSeenAt.value;
  if (started === null) {
    return null;
  }
  const seconds = Math.max(0, Math.floor((nowTick.value - started) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
});

async function onApprovalDecision(
  decision: "approve" | "always_allow" | "deny"
): Promise<void> {
  const request = approvalRequest.value;
  if (!request || !status.value) {
    return;
  }
  busy.value = true;
  try {
    await approveBrowserAction({
      sessionId: request.sessionId,
      requestId: request.requestId,
      decision,
      ...(request.programDigest
        ? { programDigest: request.programDigest }
        : {}),
      ...(request.pageRevision
        ? { pageRevision: request.pageRevision }
        : {}),
    });
  } catch (error) {
    console.error("[ManagedBrowserSessionCard] approval failed:", error);
  } finally {
    approvalRequest.value = null;
    busy.value = false;
  }
}

onMounted(() => {
  void listActiveSessions()
    .then((sessions) => {
      applyStatus(sessions.length > 0 ? sessions[0] : null);
      if (sessions.length > 0 && firstSeenAt.value === null) {
        firstSeenAt.value = Date.now();
      }
    })
    .catch(() => undefined);
  unsubscribeStatus = onManagedBrowserStatusChanged((next) => {
    if (next && firstSeenAt.value === null) {
      firstSeenAt.value = Date.now();
    }
    applyStatus(next);
  });
  // GAP-08: structured chat notices — latest three, localized.
  unsubscribeNotices = onManagedBrowserChatNotice((notice) => {
    // W06/M-FR-08: a notice is only shown on the card of the session it
    // belongs to. Legacy notices without a sessionId still render; a
    // notice published on a conversation that is neither the displayed
    // session's owner nor its root conversation is another chat's
    // business and never shows here.
    const displayed = status.value;
    if (displayed) {
      if (
        typeof notice.sessionId === "string" &&
        notice.sessionId.length > 0 &&
        notice.sessionId !== displayed.sessionId
      ) {
        return;
      }
      const noticeConversation = notice.conversationId ?? null;
      if (
        noticeConversation !== null &&
        displayed.ownerConversationId !== null &&
        displayed.rootConversationId !== null &&
        noticeConversation !== displayed.ownerConversationId &&
        noticeConversation !== displayed.rootConversationId
      ) {
        return;
      }
    }
    recentNotices.value = [
      ...recentNotices.value.filter((n) => n.eventId !== notice.eventId),
      {
        eventId: notice.eventId,
        type: notice.type,
        severity: notice.severity,
        taskLabel: notice.taskLabel ?? null,
      },
    ].slice(-3);
  });
  // GAP-08: coarse action progress (module ACTION_PROGRESS forwarding).
  unsubscribeProgress = onManagedBrowserProgress((progress) => {
    if (progress.totalSteps != null && progress.totalSteps > 0) {
      progressLine.value = `${progress.messageCode} (${progress.completedSteps}/${progress.totalSteps})`;
    } else {
      progressLine.value = progress.messageCode;
    }
  });  // GAP-08: just-in-time approval dialog for consequential actions.
  unsubscribeApprovals = onManagedBrowserApprovalRequired((request) => {
    if (
      status.value &&
      (request.sessionId === status.value.sessionId || !status.value)
    ) {
      approvalRequest.value = request;
    }
  });
  if (elapsedTicker === null) {
    elapsedTicker = setInterval(() => {
      nowTick.value = Date.now();
    }, 1_000);
  }
});

onBeforeUnmount(() => {
  // R06/C-FR-10: an unmounted card never holds the handoff dialog slot
  // (the module-scope queue is shared app-wide; a leaked claim would
  // block every future dialog).
  if (claimedSessionId.value !== null) {
    releaseHandoffDialog(claimedSessionId.value);
    claimedSessionId.value = null;
  }
  unsubscribeStatus?.();
  unsubscribeStatus = null;
  unsubscribeNotices?.();
  unsubscribeNotices = null;
  unsubscribeProgress?.();
  unsubscribeProgress = null;
  unsubscribeApprovals?.();
  unsubscribeApprovals = null;
  if (elapsedTicker !== null) {
    clearInterval(elapsedTicker);
    elapsedTicker = null;
  }
  clearScreenshot();
});
</script>

<style scoped>
.mb-session-card {
  border: 1px solid rgba(var(--v-border-opacity, 0.12));
  border-radius: 8px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 100%;
}

.mb-session-card--folded {
  padding: 2px 8px;
  gap: 0;
}

.mb-session-card__header {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  margin: 0;
  padding: 2px 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.mb-session-card__fold {
  flex: none;
}

.mb-session-card__account {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 40%;
}

.mb-session-card__platform {
  color: rgba(var(--v-theme-on-surface), 0.6);
  font-size: 0.85rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mb-session-card__proxy {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 0.75rem;
  color: #546e7a;
  border: 1px solid rgba(84, 110, 122, 0.4);
  border-radius: 999px;
  padding: 1px 6px;
  white-space: nowrap;
}

.mb-session-card__scope {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 0.75rem;
  color: rgba(var(--v-theme-on-surface), 0.65);
  border: 1px dashed rgba(var(--v-theme-on-surface), 0.35);
  border-radius: 999px;
  padding: 1px 6px;
  white-space: nowrap;
}

.mb-session-card__state {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 0.8rem;
  border-radius: 999px;
  padding: 2px 8px;
  border: 1px solid currentColor;
  white-space: nowrap;
}

/* Non-color indicators carry the tone; color is a supplement only. */
.mb-session-card__state--ok {
  color: #2e7d32;
}
.mb-session-card__state--warn {
  color: #9a6700;
}
.mb-session-card__state--busy {
  color: #546e7a;
}
.mb-session-card__state--error {
  color: #c62828;
}

.mb-session-card__origin {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8rem;
  color: rgba(var(--v-theme-on-surface), 0.7);
  overflow: hidden;
}

.mb-session-card__origin span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mb-session-card__error {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8rem;
  color: #c62828;
}

.mb-session-card__progress {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8rem;
  color: rgba(var(--v-theme-on-surface), 0.7);
}

.mb-session-card__elapsed {
  color: rgba(var(--v-theme-on-surface), 0.5);
}

.mb-session-card__notices {
  margin: 0;
  padding-left: 18px;
  font-size: 0.78rem;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mb-session-card__notice--info {
  color: #546e7a;
}
.mb-session-card__notice--success {
  color: #2e7d32;
}
.mb-session-card__notice--warning {
  color: #9a6700;
}
.mb-session-card__notice--error {
  color: #c62828;
}

.mb-session-card__shot img {
  max-width: 100%;
  max-height: 180px;
  border-radius: 6px;
  border: 1px solid rgba(var(--v-border-opacity, 0.12));
  display: block;
}

.mb-session-card__controls--secondary {
  justify-content: flex-end;
}

.mb-session-card__controls {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
</style>
