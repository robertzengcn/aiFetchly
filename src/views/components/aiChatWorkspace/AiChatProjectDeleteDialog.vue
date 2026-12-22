<template>
  <!-- TODO-10: Vuetify owns role="dialog" on its overlay element, so the
       accessible name must reference the title from THERE (aria-labelledby),
       not live on the inner card only. -->
  <v-dialog
    :model-value="modelValue"
    max-width="440"
    aria-labelledby="delete-project-dialog-title"
    @update:model-value="onToggle"
  >
    <v-card v-if="modelValue" data-testid="delete-project-dialog">
      <v-card-title
        id="delete-project-dialog-title"
        class="d-flex align-center gap-2"
      >
        <v-icon icon="mdi-delete-outline" size="20" aria-hidden="true" />
        {{ title }}
      </v-card-title>
      <v-card-text>
        <p
          class="delete-project-description"
          data-testid="delete-project-description"
        >
          {{ description }}
        </p>
        <!-- Anti-goal guard (PRD §4): the user must know disk files survive. -->
        <p
          class="delete-project-notice"
          role="note"
          data-testid="delete-project-disk-notice"
        >
          <v-icon icon="mdi-information-outline" size="16" aria-hidden="true" />
          {{ diskSafetyNotice }}
        </p>
        <!-- TODO-06: a retry after a partial failure must say what already
             happened, so the user never assumes nothing was deleted. -->
        <p
          v-if="partialDeletedCount !== null && partialDeletedCount > 0"
          role="status"
          class="text-caption mt-2"
          data-testid="delete-project-partial"
        >
          <v-icon icon="mdi-information-outline" size="14" aria-hidden="true" />
          {{ partialText }}
        </p>
        <p
          v-if="errorText"
          role="alert"
          class="text-caption text-error mt-2"
          data-testid="delete-project-error"
        >
          {{ errorText }}
        </p>
      </v-card-text>
      <v-card-actions>
        <v-spacer />
        <v-btn
          variant="text"
          :disabled="deleting"
          data-testid="delete-project-cancel"
          @click="onCancel"
        >
          {{ cancelLabel }}
        </v-btn>
        <v-btn
          color="error"
          variant="flat"
          :loading="deleting"
          :disabled="deleting"
          data-testid="delete-project-confirm"
          @click="onConfirm"
        >
          {{ confirmLabel }}
        </v-btn>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { DeleteProjectErrorCode } from "./projectFolderActionTypes";

/**
 * Confirmation dialog for deleting a project from AiFetchly (project-folder
 * actions PRD FR-06.1). The target is captured by the PARENT when opening;
 * this dialog only owns copy, the loading state and the inline error. The
 * disk-safety notice is mandatory copy — project deletion never touches the
 * user's files.
 */

const props = defineProps<{
  modelValue: boolean;
  projectName: string;
  conversationCount: number;
  /** True while the parent is deleting; disables both actions. */
  deleting: boolean;
  /** External failure hint shown inline (dialog stays open). */
  error: DeleteProjectErrorCode | null;
  /** TODO-06: chats a partially failed deletion already removed (null = none). */
  partialDeletedCount?: number | null;
}>();

// TODO-10: ONE cancellation signal. The dialog used to emit both `cancel` and
// `update:modelValue(false)` and the parent listened to both, so every cancel
// ran the close handler twice — the second run found the saved activator
// already cleared and re-scheduled focus onto the first tree row, overriding
// the intended focus restoration. The parent owns `modelValue`.
const emit = defineEmits<{
  (e: "confirm"): void;
  (e: "cancel"): void;
}>();

const { t } = useI18n();

const title = computed<string>(
  () => t("workspaceChat.deleteProjectDialog.title") || "Delete project"
);

const description = computed<string>(
  () =>
    (
      t("workspaceChat.deleteProjectDialog.description", {
        project: props.projectName,
        count: props.conversationCount,
      }) ||
      'Delete "{project}" and its {count} chat(s) from AiFetchly? This cannot be undone.'
    )
      .replace("{project}", props.projectName)
      .replace("{count}", String(props.conversationCount))
);

const diskSafetyNotice = computed<string>(
  () =>
    t("workspaceChat.deleteProjectDialog.diskSafetyNotice") ||
    "Your local files and folders on disk will not be deleted."
);

const cancelLabel = computed<string>(
  () => t("workspaceChat.deleteProjectDialog.cancel") || "Cancel"
);

const confirmLabel = computed<string>(
  () => t("workspaceChat.deleteProjectDialog.confirm") || "Delete project"
);

const partialText = computed<string>(() => {
  const count = props.partialDeletedCount ?? 0;
  return (
    t("workspaceChat.deleteProjectDialog.partialDeleted", { count }) ||
    "{count} chat(s) were already deleted."
  ).replace("{count}", String(count));
});

const errorText = computed<string | null>(() => {
  if (props.error === "busy") {
    return (
      t("workspaceChat.deleteProjectDialog.errorBusy") ||
      "A conversation in this project is currently running. Stop it before deleting the project."
    );
  }
  // TODO-05: a queued turn, an unverifiable busy check and a changed
  // membership each get actionable copy instead of the generic failure.
  if (props.error === "queued") {
    return (
      t("workspaceChat.deleteProjectDialog.errorQueued") ||
      "A conversation in this project has a queued turn. Wait for it to finish or cancel it before deleting the project."
    );
  }
  if (props.error === "unverifiable") {
    return (
      t("workspaceChat.deleteProjectDialog.errorUnverifiable") ||
      "Could not verify that no chat in this project is running. Try again in a moment."
    );
  }
  if (props.error === "changed") {
    return (
      t("workspaceChat.deleteProjectDialog.errorChanged", {
        count: props.conversationCount,
      }) ||
      "This project's chats changed since you opened this dialog. It now has {count} chat(s). Review and confirm again."
    ).replace("{count}", String(props.conversationCount));
  }
  if (props.error === "failed") {
    return (
      t("workspaceChat.deleteProjectDialog.errorFailed") ||
      "Could not delete this project. Please try again."
    );
  }
  return null;
});

function onConfirm(): void {
  if (props.deleting) return;
  emit("confirm");
}

/** Cancel / Escape / backdrop: ignored while the deletion is in flight. */
function onCancel(): void {
  if (props.deleting) return;
  emit("cancel");
}

/** Vuetify closes the overlay on Escape / backdrop: that is a cancel too. */
function onToggle(value: boolean): void {
  if (!value) onCancel();
}
</script>

<style scoped>
.delete-project-description {
  margin-bottom: 8px;
}

.delete-project-notice {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border-radius: 6px;
  background: rgba(var(--v-theme-primary), 0.12);
  color: rgb(var(--v-theme-primary));
  font-size: 13px;
}
</style>
