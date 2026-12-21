<template>
  <section class="email-review" data-testid="email-reply-review">
    <h3>{{ t('emailReply.chatReviewTitle') || 'Review email reply' }}</h3>
    <p v-if="loading">{{ t('emailReply.chatLoading') || 'Loading email…' }}</p>
    <template v-if="draft">
      <p>{{ draft.recipientAddress }}</p>
      <template v-if="editing">
        <v-text-field
          v-model="editSubject"
          :label="t('emailReply.chatSubjectLabel') || 'Subject'"
          :disabled="saving"
          variant="outlined"
          density="compact"
          hide-details
          class="mb-2"
          data-testid="email-reply-subject-input"
        />
        <v-textarea
          v-model="editBodyText"
          :label="t('emailReply.chatBodyLabel') || 'Reply body'"
          :disabled="saving"
          variant="outlined"
          density="compact"
          rows="5"
          auto-grow
          hide-details
          class="mb-2"
          data-testid="email-reply-body-input"
        />
        <p
          v-if="validationError"
          class="email-review__validation"
          role="alert"
          data-testid="email-reply-validation-error"
        >
          {{ t('emailReply.chatEditValidationError') || 'Subject and reply body cannot be empty.' }}
        </p>
      </template>
      <template v-else>
        <strong>{{ draft.subject }}</strong>
        <pre>{{ draft.bodyText }}</pre>
      </template>
      <ReplyDraftReviewCard
        v-if="draft.requiresHumanReview"
        :key="`${draftId}-${draft.currentRevisionId ?? 0}`"
        :draft-id="draftId"
      />
      <div v-if="canEditOrSend" class="email-review__actions">
        <template v-if="editing">
          <v-btn
            :loading="saving"
            :disabled="saving"
            data-testid="email-reply-save"
            @click="saveEdit"
          >
            {{ saving ? (t('emailReply.chatSaving') || 'Saving…') : (t('emailReply.chatSave') || 'Save') }}
          </v-btn>
          <v-btn
            variant="text"
            :disabled="saving"
            data-testid="email-reply-cancel"
            @click="cancelEdit"
          >
            {{ t('emailReply.chatCancel') || 'Cancel' }}
          </v-btn>
        </template>
        <template v-else>
          <v-btn
            variant="outlined"
            :disabled="busy"
            data-testid="email-reply-edit"
            @click="startEdit"
          >
            {{ t('emailReply.chatEdit') || 'Edit' }}
          </v-btn>
          <v-btn
            :loading="busy"
            :disabled="busy"
            data-testid="email-reply-approve-send"
            @click="approveAndSend"
          >
            {{ busy ? (t('emailReply.chatSending') || 'Sending…') : (t('emailReply.chatApproveSend') || 'Approve and send') }}
          </v-btn>
        </template>
      </div>
      <p v-if="draft.status === 'sent'" role="status">{{ t('emailReply.chatSent') || 'Email sent' }}</p>
    </template>
    <p v-if="error" role="alert">{{ t('emailReply.chatError') || 'Unable to complete this action. Reload the conversation to check the email status.' }}</p>
  </section>
</template>
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  getEmailReplyDraft,
  updateEmailReplyDraft,
  approveEmailReplyDraft,
  sendEmailReply,
  type ReplyDraftDetail,
} from '@/views/api/emailreply';
import ReplyDraftReviewCard from '@/views/pages/emailreply/widgets/ReplyDraftReviewCard.vue';

const props = defineProps<{ draftId: number }>();
const { t } = useI18n();
const draft = ref<ReplyDraftDetail | null>(null);
const loading = ref(false);
const busy = ref(false);
const saving = ref(false);
const editing = ref(false);
const editSubject = ref('');
const editBodyText = ref('');
const validationError = ref(false);
const error = ref(false);

const canEditOrSend = computed(
  () => draft.value !== null && (draft.value.status === 'draft' || draft.value.status === 'approved')
);

watch(() => props.draftId, async (id): Promise<void> => {
  draft.value = null;
  loading.value = true;
  editing.value = false;
  saving.value = false;
  editSubject.value = '';
  editBodyText.value = '';
  validationError.value = false;
  error.value = false;
  try {
    const detail = await getEmailReplyDraft(id);
    if (props.draftId === id) draft.value = detail;
  } catch { if (props.draftId === id) error.value = true; }
  finally { if (props.draftId === id) loading.value = false; }
}, { immediate: true });

function startEdit(): void {
  if (!draft.value || busy.value || saving.value) return;
  editSubject.value = draft.value.subject;
  editBodyText.value = draft.value.bodyText;
  validationError.value = false;
  error.value = false;
  editing.value = true;
}

function cancelEdit(): void {
  if (saving.value) return;
  editing.value = false;
  validationError.value = false;
  error.value = false;
}

async function saveEdit(): Promise<void> {
  if (
    saving.value ||
    busy.value ||
    !editing.value ||
    !canEditOrSend.value ||
    !draft.value
  ) {
    return;
  }
  const trimmedSubject = editSubject.value.trim();
  if (!trimmedSubject || !editBodyText.value.trim()) {
    validationError.value = true;
    return;
  }
  const id = props.draftId;
  const savedBodyText = editBodyText.value;
  saving.value = true;
  validationError.value = false;
  error.value = false;
  let persisted = false;
  try {
    await updateEmailReplyDraft({
      id,
      subject: trimmedSubject,
      bodyText: savedBodyText,
      bodyHtml: null,
    });
    persisted = true;
    const refreshed = await getEmailReplyDraft(id);
    if (props.draftId === id) {
      draft.value = refreshed;
      editing.value = false;
    }
  } catch {
    if (props.draftId === id) {
      if (persisted && draft.value) {
        draft.value = {
          ...draft.value,
          subject: trimmedSubject,
          bodyText: savedBodyText,
          bodyHtml: null,
          status: 'draft',
        };
        editing.value = false;
      }
      error.value = true;
    }
  } finally {
    if (props.draftId === id) saving.value = false;
  }
}

async function approveAndSend(): Promise<void> {
  if (busy.value || saving.value || editing.value || !draft.value) return;
  const id = props.draftId;
  const reviewedRevision = draft.value.currentRevisionId;
  busy.value = true;
  error.value = false;
  try {
    const approval = await approveEmailReplyDraft(id);
    if (approval.revisionId !== reviewedRevision) {
      draft.value = await getEmailReplyDraft(id);
      error.value = true;
      return;
    }
    const outcome = await sendEmailReply({ draftId: id, approvalToken: approval.token });
    if (props.draftId === id) {
      // Disable repeat submission even if the following refresh fails.
      draft.value = null;
      error.value = outcome.status !== 'sent';
      draft.value = await getEmailReplyDraft(id);
    }
  } catch { if (props.draftId === id) error.value = true; }
  finally { busy.value = false; }
}
</script>
<style scoped>
.email-review { flex: 0 0 auto; border: 1px solid var(--app-border); border-radius: 12px; padding: 16px; min-width: 0; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
.email-review__actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.email-review__validation { color: rgb(var(--v-theme-error)); margin: 4px 0 0; font-size: 0.875rem; }
button { padding: 8px 16px; border: 1px solid currentColor; border-radius: 8px; }
</style>
