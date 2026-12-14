<template>
  <div class="browser-sign-in-review" data-testid="browser-sign-in-review">
    <p class="browser-sign-in-review__domain">{{ record.siteDomain }}</p>
    <template v-if="record.status === 'saved'">
      <div class="browser-sign-in-review__fields">
        <div class="browser-sign-in-review__field" data-testid="review-username">
          <span class="browser-sign-in-review__label">
            {{ t("browserSignIn.username") || "Username" }}
          </span>
          <span class="browser-sign-in-review__value">
            {{ displayUsername }}
          </span>
        </div>
        <div class="browser-sign-in-review__field" data-testid="review-email">
          <span class="browser-sign-in-review__label">
            {{ t("browserSignIn.email") || "Email" }}
          </span>
          <span class="browser-sign-in-review__value">
            {{ displayEmail }}
          </span>
        </div>
        <div class="browser-sign-in-review__field" data-testid="review-password">
          <span class="browser-sign-in-review__label">
            {{ t("browserSignIn.password") || "Password" }}
          </span>
          <span class="browser-sign-in-review__value">
            {{ displayPassword }}
          </span>
        </div>
      </div>
    </template>
    <template v-else>
      <p v-if="record.prefillUsername" class="browser-sign-in-review__user">
        {{ record.prefillUsername }}
      </p>
      <p>{{ t("browserSignIn.signMyself") || "I'll sign in myself" }}</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { SignInRecord } from "./signInCardHistory";

const props = defineProps<{
  record: SignInRecord;
}>();

const { t } = useI18n();

const displayUsername = computed(
  (): string => props.record.submittedUsername || props.record.prefillUsername || "—"
);

const displayEmail = computed(
  (): string => props.record.submittedEmail || "—"
);

const displayPassword = computed((): string =>
  props.record.hasSubmittedPassword === false ? "—" : "••••••••"
);
</script>

<style scoped>
.browser-sign-in-review {
  padding: 10px 12px;
  font-size: 13px;
}

.browser-sign-in-review__domain {
  margin: 0 0 8px;
  font-weight: 650;
}

.browser-sign-in-review__fields {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.browser-sign-in-review__field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.browser-sign-in-review__label {
  font-size: 11px;
  opacity: 0.7;
}

.browser-sign-in-review__value {
  font-size: 13px;
  word-break: break-word;
}

.browser-sign-in-review__user {
  margin: 0 0 4px;
}
</style>
