<template>
  <v-card class="browser-credential-card" data-testid="browser-credential-card" density="compact">
    <v-card-title class="browser-credential-card__title">
      {{ title }}
    </v-card-title>
    <v-card-text class="browser-credential-card__body">
      <p class="browser-credential-card__hint">
        {{ t('browserSignIn.popHint') || 'After you submit, the assistant types the username and password into the browser.' }}
      </p>
      <p
        v-if="props.reason"
        class="browser-credential-card__reason text-warning text-caption"
        data-testid="credential-reason"
      >
        {{ props.reason }}
      </p>
      <v-text-field
        v-model="username"
        :label="t('browserSignIn.username') || 'Username'"
        density="compact"
        hide-details
        autocomplete="username"
        :disabled="props.passwordOnly === true"
        data-testid="credential-username"
      />
      <v-text-field
        v-model="email"
        :label="t('browserSignIn.email') || 'Email'"
        density="compact"
        hide-details
        autocomplete="email"
        data-testid="credential-email"
      />
      <v-text-field
        v-model="password"
        :label="t('browserSignIn.password') || 'Password'"
        density="compact"
        hide-details
        type="password"
        :autocomplete="props.mode === 'login' ? 'current-password' : 'new-password'"
        data-testid="credential-password"
      />
      <v-checkbox
        v-model="save"
        density="compact"
        hide-details
        :label="t('browserSignIn.saveForFuture') || 'Save for future use'"
        data-testid="credential-save"
      />
      <p v-if="errorMessage" class="text-error text-caption">{{ errorMessage }}</p>
    </v-card-text>
    <v-card-actions class="browser-credential-card__actions">
      <v-btn
        size="small"
        color="primary"
        :disabled="!canSubmit"
        data-testid="credential-submit"
        @click="submit"
      >
        {{ submitLabel }}
      </v-btn>
      <v-btn size="small" variant="text" data-testid="credential-self" @click="signSelf">
        {{ t('browserSignIn.signMyself') || "I'll sign in myself" }}
      </v-btn>
      <v-btn size="small" variant="text" data-testid="credential-cancel" @click="cancel">
        {{ t('common.cancel') || 'Cancel' }}
      </v-btn>
    </v-card-actions>
  </v-card>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { submitBrowserLoginCredential } from "@/views/api/managedBrowser";

const props = defineProps<{
  requestId: string;
  conversationId: string;
  /** Site domain from the MAIN process — never from the model. */
  siteDomain: string;
  mode: "login" | "register" | "update";
  prefillUsername?: string | null;
  reason?: string | null;
  /** A-FR-05: a username-only saved account asks for the PASSWORD only. */
  passwordOnly?: boolean;
}>();

export interface SubmittedCredentialSummary {
  username: string;
  email: string;
  hasPassword: boolean;
}

const emit = defineEmits<{
  (event: "submitted", payload: SubmittedCredentialSummary): void;
  (event: "handoff"): void;
  (event: "cancelled"): void;
  (event: "expired"): void;
}>();

const { t } = useI18n();
// The site domain ALWAYS comes from the main process (A-FR-05).
const title = computed(() => {
  const heading =
    props.mode === "register"
      ? t("browserSignIn.createAccountTitle") || "Create an account"
      : t("browserSignIn.cardTitle") || "Secure credentials store";
  return `${heading} — ${props.siteDomain}`;
});
const submitLabel = computed((): string => {
  if (props.mode === "register") {
    return t("browserSignIn.createAccount") || "Create account";
  }
  if (props.mode === "update") {
    return t("browserSignIn.updateCredentials") || "Update credentials";
  }
  return t("browserSignIn.submit") || "Sign in";
});
const hintedUsername = props.prefillUsername ?? "";
const username = ref(hintedUsername);
const email = ref(hintedUsername.includes("@") ? hintedUsername : "");
const password = ref("");
const save = ref(true);
const errorMessage = ref("");

const loginName = computed(
  (): string => username.value.trim() || email.value.trim()
);

const canSubmit = computed(
  // A saved username-only account keeps the username fixed and asks for
  // the password. Email stays editable. Either username or email is enough
  // for the assistant to type into the browser.
  () => loginName.value.length > 0 && password.value.length > 0
);

async function submit(): Promise<void> {
  if (!canSubmit.value) {
    errorMessage.value = t("browserSignIn.missingFields");
    return;
  }
  const result = await submitBrowserLoginCredential({
    requestId: props.requestId,
    conversationId: props.conversationId,
    username: loginName.value,
    email: email.value.trim(),
    password: password.value,
    save: save.value,
    cancelled: false,
  });
  if (!result.accepted) {
    password.value = "";
    errorMessage.value = t('browserSignIn.expired') || 'This sign-in request expired. Try again.';
    emit("expired");
    return;
  }
  const submittedSummary: SubmittedCredentialSummary = {
    username: loginName.value,
    email: email.value.trim(),
    hasPassword: password.value.length > 0,
  };
  password.value = "";
  emit("submitted", submittedSummary);
}

async function signSelf(): Promise<void> {
  // C-FR-13: manual sign-in during takeover — the password stays with the user.
  await submitBrowserLoginCredential({
    requestId: props.requestId,
    conversationId: props.conversationId,
    username: username.value.trim() || "-",
    password: "-",
    save: false,
    cancelled: true,
  });
  emit("handoff");
}

function cancel(): void {
  // Closing the form leaves the card in the chat so it can be opened again.
  emit("cancelled");
}
</script>

<style scoped>
.browser-credential-card__title {
  padding: 8px 12px 0;
  font-size: 14px;
  line-height: 1.3;
}

.browser-credential-card__body {
  padding: 6px 12px 0;
}

.browser-credential-card__hint {
  margin: 0 0 6px;
  font-size: 12px;
  line-height: 1.3;
  opacity: 0.75;
}

.browser-credential-card__actions {
  padding: 4px 8px 8px;
}
</style>
