<template>
  <div
    v-for="record in rows"
    :key="record.requestId"
    class="browser-sign-in-slot"
    data-testid="browser-sign-in-history"
    style="margin: 12px 0 16px"
  >
    <button
      type="button"
      class="browser-sign-in-card"
      :class="{ 'browser-sign-in-card--checked': record.status === 'saved' }"
      :data-testid="record.status === 'saved' ? 'browser-sign-in-checked' : 'browser-sign-in-offer'"
      :aria-expanded="formOpenId === record.requestId"
      @click="toggleRecord(record, $event)"
    >
      <span v-if="record.status === 'saved'" class="browser-sign-in-card__mark" aria-hidden="true">✓</span>
      <span class="browser-sign-in-card__title">{{ faceTitle(record) }}</span>
      <span class="browser-sign-in-card__domain">{{ record.siteDomain }}</span>
      <span class="browser-sign-in-card__hint">{{ faceHint(record) }}</span>
    </button>
    <div
      v-show="formOpenId === record.requestId"
      class="browser-sign-in-pop"
      :class="{ 'browser-sign-in-pop--open': formOpenId === record.requestId }"
      data-testid="browser-credential-pop"
      :style="popStyle"
      @click.stop
    >
      <div class="browser-sign-in-review" data-testid="browser-sign-in-review">
        <p class="browser-sign-in-review__domain">{{ record.siteDomain }}</p>
        <p v-if="record.prefillUsername" class="browser-sign-in-review__user">
          {{ record.prefillUsername }}
        </p>
        <p>{{ reviewLabel(record) }}</p>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { useI18n } from "vue-i18n";
import { signInCardRecords, type SignInRecord } from "./signInCardHistory";

const props = defineProps<{
  conversationId: string;
  afterMessageId?: string;
  trailing?: boolean;
}>();

const { t } = useI18n();
const formOpenId = ref<string | null>(null);
const popStyle = ref<Record<string, string>>({});

const rows = computed((): SignInRecord[] =>
  signInCardRecords.value.filter((row: SignInRecord): boolean => {
    if (row.status === "open" || row.conversationId !== props.conversationId) {
      return false;
    }
    if (props.trailing === true) {
      return row.anchorMessageId === null;
    }
    return row.anchorMessageId === props.afterMessageId;
  })
);

function faceTitle(record: SignInRecord): string {
  if (record.mode === "register") {
    return t("browserSignIn.createAccountTitle") || "Create an account";
  }
  return t("browserSignIn.cardTitle") || "Secure credentials store";
}

function faceHint(record: SignInRecord): string {
  const status =
    record.status === "saved"
      ? t("browserSignIn.saved") || "Saved"
      : t("browserSignIn.signMyself") || "I'll sign in myself";
  const review = t("browserSignIn.clickToReview") || "Click to review";
  return `${status}. ${review}`;
}

function reviewLabel(record: SignInRecord): string {
  if (record.status === "saved") {
    return t("browserSignIn.saved") || "Saved";
  }
  return t("browserSignIn.signMyself") || "I'll sign in myself";
}

function placePop(anchor: HTMLElement): void {
  const rect = anchor.getBoundingClientRect();
  const width = Math.min(Math.max(rect.width, 320), window.innerWidth - 16);
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
  popStyle.value = {
    left: `${Math.round(left)}px`,
    width: `${Math.round(width)}px`,
    bottom: `${Math.round(window.innerHeight - rect.top + 8)}px`,
  };
}

function toggleRecord(record: SignInRecord, event: MouseEvent): void {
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
    placePop(target);
  });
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
