<template>
  <v-card
    variant="outlined"
    class="email-forward-card"
    data-testid="email-forward-review-card"
  >
    <v-card-text class="py-3">
      <div class="d-flex align-center justify-space-between flex-wrap ga-2 mb-2">
        <div class="d-flex align-center ga-2">
          <v-icon size="small" color="primary">mdi-forward</v-icon>
          <span class="text-subtitle-2 font-weight-medium">
            {{ t("emailOrganization.chat_forward_review_title") || "Review email forward" }}
          </span>
        </div>
        <v-chip
          size="x-small"
          variant="tonal"
          :color="statusChipColor"
          data-testid="forward-review-status"
        >
          {{ statusChipLabel }}
        </v-chip>
      </div>

      <v-progress-linear
        v-if="loading"
        indeterminate
        color="primary"
        class="mb-3"
      />

      <v-alert
        v-if="errorMessage"
        type="error"
        variant="tonal"
        density="compact"
        class="mb-3"
        role="alert"
      >
        {{ errorMessage }}
      </v-alert>

      <v-alert
        v-else-if="preview && preview.expired && !sent && !discarded"
        type="warning"
        variant="tonal"
        density="compact"
        class="mb-3"
        role="alert"
      >
        {{
          t("emailOrganization.draft_expired") ||
          "The draft content expired. Cancel and reopen to refresh it."
        }}
      </v-alert>

      <template v-if="preview && !discarded">
        <div class="email-forward-card__meta text-body-2 mb-3">
          <div class="email-forward-card__row">
            <span class="email-forward-card__label text-medium-emphasis">
              {{ t("emailOrganization.from_identity") || "Send as" }}:
            </span>
            <span class="email-forward-card__value">{{ formattedFrom }}</span>
          </div>
          <div class="email-forward-card__row">
            <span class="email-forward-card__label text-medium-emphasis">
              {{ t("emailOrganization.chat_forward_to") || "To" }}:
            </span>
            <span class="email-forward-card__value" data-testid="forward-review-to">
              {{ preview.to.join(", ") }}
            </span>
          </div>
          <div v-if="preview.cc.length > 0" class="email-forward-card__row">
            <span class="email-forward-card__label text-medium-emphasis">
              {{ t("emailOrganization.chat_forward_cc") || "Cc" }}:
            </span>
            <span class="email-forward-card__value">{{ preview.cc.join(", ") }}</span>
          </div>
          <div v-if="preview.bcc.length > 0" class="email-forward-card__row">
            <span class="email-forward-card__label text-medium-emphasis">
              {{ t("emailOrganization.chat_forward_bcc") || "Bcc" }}:
            </span>
            <span class="email-forward-card__value">{{ preview.bcc.join(", ") }}</span>
          </div>
          <div class="email-forward-card__row">
            <span class="email-forward-card__label text-medium-emphasis">
              {{ t("emailOrganization.subject_label") || "Subject" }}:
            </span>
            <strong class="email-forward-card__value" data-testid="forward-review-subject">
              {{ preview.subject }}
            </strong>
          </div>
          <div v-if="preview.note" class="email-forward-card__row">
            <span class="email-forward-card__label text-medium-emphasis">
              {{ t("emailOrganization.note_label") || "Note" }}:
            </span>
            <span class="email-forward-card__value">{{ preview.note }}</span>
          </div>
        </div>

        <div v-if="selectedAttachments.length > 0" class="mb-3">
          <div class="text-caption text-medium-emphasis mb-1">
            {{ t("emailOrganization.attachments_header") || "Attachments" }}
            ({{ selectedAttachments.length }}, {{ formattedAttachmentBytes }})
          </div>
          <div class="d-flex flex-wrap ga-1">
            <v-chip
              v-for="entry in selectedAttachments"
              :key="entry.partId"
              size="x-small"
              variant="outlined"
              prepend-icon="mdi-paperclip"
            >
              {{ entry.displayName }} ({{ formatBytes(entry.decodedSize) }})
            </v-chip>
          </div>
        </div>

        <v-alert
          v-if="preview.validationFindings.length > 0"
          type="warning"
          variant="tonal"
          density="compact"
          class="mb-3"
          data-testid="forward-review-findings"
        >
          {{ t("emailOrganization.findings_header") || "Content findings:" }}
          {{ preview.validationFindings.join(", ") }}
        </v-alert>

        <div class="email-forward-card__preview mb-3" data-testid="forward-review-body">
          <pre>{{ preview.bodyPreviewText }}</pre>
        </div>

        <div v-if="sent" class="mt-2" role="status" data-testid="forward-review-sent">
          <v-alert
            type="success"
            variant="tonal"
            density="compact"
            class="mb-2"
          >
            {{
              t("emailOrganization.chat_forward_sent") ||
              "Email forwarded successfully."
            }}
          </v-alert>
          <EmailOrganizationOperationCard
            v-if="sentOperationId"
            :operation-id="sentOperationId"
          />
        </div>

        <div
          v-else-if="!preview.expired"
          class="d-flex align-center justify-end ga-2 mt-2"
        >
          <v-btn
            variant="text"
            size="small"
            data-testid="forward-review-discard"
            :disabled="busy || discarding"
            :loading="discarding"
            @click="onDiscard"
          >
            {{ t("emailOrganization.chat_forward_discard") || "Discard" }}
          </v-btn>
          <v-btn
            color="primary"
            size="small"
            prepend-icon="mdi-send"
            data-testid="forward-review-send"
            :disabled="!canForward"
            :loading="busy"
            @click="onForward"
          >
            {{
              busy
                ? t("emailOrganization.chat_forward_sending") || "Forwarding…"
                : t("emailOrganization.send_button") || "Send forward"
            }}
          </v-btn>
        </div>
      </template>

      <p
        v-else-if="discarded"
        class="text-body-2 text-medium-emphasis mb-0"
        role="status"
        data-testid="forward-review-discarded"
      >
        {{
          t("emailOrganization.chat_forward_discarded") ||
          "Forward draft discarded."
        }}
      </p>
    </v-card-text>
  </v-card>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  authorizeForwardRevision,
  discardForwardDraft,
  getForwardDraftDetail,
  sendApprovedForward,
  type ForwardDraftPreviewDto,
} from "@/views/api/emailorganization";
import EmailOrganizationOperationCard from "@/views/components/emailOrganization/EmailOrganizationOperationCard.vue";

const props = defineProps<{
  draftId: number;
  revisionId?: number;
}>();

const { t } = useI18n();

const preview = ref<ForwardDraftPreviewDto | null>(null);
const loading = ref(false);
const busy = ref(false);
const discarding = ref(false);
const sent = ref(false);
const discarded = ref(false);
const sentOperationId = ref<string | null>(null);
const errorMessage = ref<string | null>(null);

const formattedFrom = computed(() => {
  if (!preview.value) return "";
  return preview.value.fromName
    ? `${preview.value.fromName} <${preview.value.fromAddress}>`
    : preview.value.fromAddress;
});

const selectedAttachments = computed(() =>
  (preview.value?.attachmentManifest ?? []).filter((item) => item.selected)
);

const formattedAttachmentBytes = computed(() =>
  formatBytes(preview.value?.selectedAttachmentBytes ?? 0)
);

const canForward = computed(
  () =>
    !loading.value &&
    !busy.value &&
    !discarding.value &&
    !sent.value &&
    !discarded.value &&
    preview.value !== null &&
    !preview.value.expired &&
    preview.value.to.length +
      preview.value.cc.length +
      preview.value.bcc.length >
      0
);

const statusChipColor = computed(() => {
  if (sent.value) return "success";
  if (discarded.value) return "default";
  if (preview.value?.expired) return "warning";
  return "primary";
});

const statusChipLabel = computed(() => {
  if (sent.value) {
    return t("emailOrganization.chat_forward_status_sent") || "Sent";
  }
  if (discarded.value) {
    return t("emailOrganization.chat_forward_status_discarded") || "Discarded";
  }
  if (preview.value?.expired) {
    return t("emailOrganization.chat_forward_status_expired") || "Expired";
  }
  return t("emailOrganization.chat_forward_status_ready") || "Ready to forward";
});

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function loadDraft(id: number): Promise<void> {
  loading.value = true;
  errorMessage.value = null;
  preview.value = null;
  sent.value = false;
  discarded.value = false;
  sentOperationId.value = null;
  try {
    const detail = await getForwardDraftDetail(id);
    if (props.draftId !== id) return;
    if (!detail) {
      errorMessage.value =
        t("emailOrganization.chat_forward_unavailable") ||
        "Forward draft is no longer available.";
      return;
    }
    preview.value = detail;
  } catch (err: unknown) {
    if (props.draftId === id) {
      errorMessage.value =
        err instanceof Error
          ? err.message
          : t("emailOrganization.chat_forward_load_failed") ||
            "Failed to load forward draft.";
    }
  } finally {
    if (props.draftId === id) loading.value = false;
  }
}

watch(
  () => props.draftId,
  (id) => {
    void loadDraft(id);
  },
  { immediate: true }
);

function resolveSendFailureMessage(
  outcome: { error?: string; code?: string },
  fallback: string
): string {
  return outcome.error ?? outcome.code ?? fallback;
}

function isForwardSubmitted(outcome: {
  status: string;
  priorOutcome?: string;
}): boolean {
  return (
    outcome.status === "submitted" ||
    (outcome.status === "already_processed" &&
      outcome.priorOutcome === "succeeded")
  );
}

async function onForward(): Promise<void> {
  if (!canForward.value || !preview.value) return;
  const { draftId, revisionId } = preview.value;
  busy.value = true;
  errorMessage.value = null;
  const fallbackError =
    t("emailOrganization.chat_forward_send_failed") || "Unable to send forward.";
  try {
    const auth = await authorizeForwardRevision({ draftId, revisionId });
    const outcome = await sendApprovedForward({
      draftId,
      revisionId,
      authorizationId: auth.authorizationId,
    });
    if (props.draftId !== draftId) return;
    if (isForwardSubmitted(outcome)) {
      sent.value = true;
      sentOperationId.value = outcome.operationId;
    } else {
      errorMessage.value = resolveSendFailureMessage(outcome, fallbackError);
    }
  } catch (err: unknown) {
    if (props.draftId === draftId) {
      errorMessage.value = err instanceof Error ? err.message : fallbackError;
    }
  } finally {
    busy.value = false;
  }
}

async function onDiscard(): Promise<void> {
  if (busy.value || discarding.value || !preview.value) return;
  const draftId = preview.value.draftId;
  discarding.value = true;
  errorMessage.value = null;
  try {
    await discardForwardDraft(draftId);
    if (props.draftId === draftId) {
      discarded.value = true;
    }
  } catch (err: unknown) {
    if (props.draftId === draftId) {
      errorMessage.value =
        err instanceof Error
          ? err.message
          : t("emailOrganization.chat_forward_discard_failed") ||
            "Failed to discard draft.";
    }
  } finally {
    discarding.value = false;
  }
}
</script>

<style scoped>
.email-forward-card {
  flex: 0 0 auto;
  border-radius: 12px;
  min-width: 0;
}

.email-forward-card__meta {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.email-forward-card__row {
  display: flex;
  gap: 8px;
  align-items: baseline;
  min-width: 0;
}

.email-forward-card__label {
  flex: 0 0 auto;
  min-width: 64px;
}

.email-forward-card__value {
  min-width: 0;
  overflow-wrap: anywhere;
}

.email-forward-card__preview {
  max-height: 260px;
  overflow-y: auto;
  padding: 12px;
  border: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  border-radius: 8px;
  background: rgba(var(--v-theme-on-surface), 0.03);
}

.email-forward-card__preview pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  font-size: 0.875rem;
  line-height: 1.5;
}
</style>
