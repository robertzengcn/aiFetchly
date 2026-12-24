<template>
  <v-card
    ref="card"
    class="workspace-required-card"
    elevation="2"
    rounded
    border
    data-testid="workspace-required"
    :data-conversation-id="conversationId"
  >
    <v-card-item>
      <div class="workspace-required-card__header">
        <v-icon size="small" color="primary">mdi-folder-plus-outline</v-icon>
        <span class="text-subtitle-1 font-weight-bold">{{ titleText }}</span>
      </div>
    </v-card-item>

    <v-card-text>
      <!-- Sidebar project actions TODO-03: a folder pre-bound by the sidebar
           `+` (pending approval) is offered for approval in place — the user
           never has to pick the same folder again. -->
      <p class="text-body-2" data-testid="workspace-required-body">
        {{ bodyTextWithPending }}
      </p>
      <p v-if="errorText" class="text-error text-body-2 mt-2">
        <v-icon size="small" start>mdi-alert-circle-outline</v-icon>
        {{ errorText }}
      </p>
    </v-card-text>

    <v-card-actions class="workspace-required-card__actions">
      <v-spacer />
      <v-btn
        variant="text"
        :disabled="loading"
        data-testid="workspace-required-cancel"
        @click="onCancel"
      >
        {{ cancelText }}
      </v-btn>
      <v-btn
        ref="pickButton"
        :variant="pendingBinding ? 'text' : 'flat'"
        :color="pendingBinding ? undefined : 'primary'"
        data-testid="workspace-required-pick"
        :disabled="loading"
        @click="onPick"
      >
        <v-icon start size="small">mdi-folder-open</v-icon>
        {{ pendingBinding ? pickAnotherText : pickText }}
      </v-btn>
      <v-btn
        v-if="pendingBinding"
        color="primary"
        variant="flat"
        data-testid="workspace-required-approve"
        :loading="loading"
        :disabled="loading"
        @click="onApprovePending"
      >
        <v-icon start size="small">mdi-check-circle-outline</v-icon>
        {{ approveText }}
      </v-btn>
    </v-card-actions>
  </v-card>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  setWorkspace,
  approveWorkspace,
  listWorkspaces,
  pickFolder,
} from "@/views/api/workspace";
import { workspaceGroupDisplayName } from "@/views/components/aiChatWorkspace/workspaceGroupPresentation";
import type { WorkspaceSummary } from "@/entityTypes/workspaceTypes";

const props = defineProps<{
  conversationId: string;
  fileRequest?: boolean;
}>();

const emit = defineEmits<{
  (e: "approved", workspaceId: number, rootPath: string): void;
  (e: "cancel"): void;
}>();

const { t } = useI18n();

const loading = ref(false);
const errorText = ref<string | null>(null);
const card = ref<{ $el: unknown } | null>(null);
const pickButton = ref<{ $el: unknown } | null>(null);
/**
 * Sidebar project actions TODO-03: the NEWEST binding of this conversation
 * while it is still pending — a folder the sidebar `+` pre-bound. Approval is
 * never implicit; the user confirms it here without picking the folder again.
 */
const pendingBinding = ref<WorkspaceSummary | null>(null);

function focusPickButton(): void {
  const button = pickButton.value?.$el;
  if (button instanceof HTMLButtonElement) button.focus();
}

function containsFocus(): boolean {
  const element = card.value?.$el;
  return element instanceof HTMLElement && element.contains(document.activeElement);
}

defineExpose({ focusPickButton, containsFocus });

const titleText = t("workspace.required.title") || "Choose a workspace folder";
const bodyText = computed((): string =>
  props.fileRequest
    ? t("workspace.required.fileRequest") ||
      "Choose a folder where AI can read, edit, and save files. Then ask AI to try again."
    : t("workspace.required.body") || "Pick a folder for this conversation's workspace."
);
const cancelText = t("workspace.required.cancel") || "Cancel";
const pickText = t("workspace.required.pick") || "Pick folder";
const pickAnotherText =
  t("workspace.required.pendingPickAnother") || "Pick another folder";
const approveText = t("workspace.required.pendingApprove") || "Approve folder";
const approveFailedText =
  t("workspace.required.approveFailed") || "Failed to approve workspace.";

/**
 * Only the newest binding is effective (newest row wins, id breaks same-second
 * ties); offering an older pending row would approve a superseded folder.
 */
function newestPendingBinding(
  bindings: readonly WorkspaceSummary[]
): WorkspaceSummary | null {
  const newest = bindings.reduce<WorkspaceSummary | null>(
    (acc, binding) => (!acc || binding.id > acc.id ? binding : acc),
    null
  );
  return newest?.approvalState === "pending" ? newest : null;
}

async function loadPendingBinding(): Promise<void> {
  const conversationId = props.conversationId;
  pendingBinding.value = null;
  try {
    const bindings = await listWorkspaces(conversationId);
    if (props.conversationId !== conversationId) return; // stale response
    pendingBinding.value = newestPendingBinding(bindings);
  } catch (err) {
    // Non-fatal: the classic pick-a-folder flow still works.
    console.warn(
      "[WorkspaceRequiredCard] pending binding lookup failed (non-fatal):",
      err
    );
  }
}

void loadPendingBinding();
watch(
  () => props.conversationId,
  () => {
    void loadPendingBinding();
  }
);

const bodyTextWithPending = computed((): string =>
  pendingBinding.value
    ? t("workspace.required.pendingBody", {
        folder: workspaceGroupDisplayName(
          {
            displayName: pendingBinding.value.label ?? "",
            canonicalRootPath: pendingBinding.value.rootPath,
          },
          ""
        ),
      }) || bodyText.value
    : bodyText.value
);

function onCancel(): void {
  emit("cancel");
}

/** Approve the pre-bound pending folder in place (TODO-03). */
async function onApprovePending(): Promise<void> {
  const binding = pendingBinding.value;
  if (!binding) return;
  errorText.value = null;
  loading.value = true;
  try {
    const approved = await approveWorkspace(binding.id);
    if (!approved) {
      errorText.value = approveFailedText;
      return;
    }
    emit("approved", approved.id, approved.rootPath);
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

async function onPick(): Promise<void> {
  errorText.value = null;
  loading.value = true;
  try {
    const folder = await pickFolder();
    if (!folder) {
      // User cancelled the OS dialog - no error, just bail.
      return;
    }
    const created = await setWorkspace({
      conversationId: props.conversationId,
      rootPath: folder,
    });
    if (!created) {
      errorText.value = "Failed to create workspace.";
      return;
    }
    const approved = await approveWorkspace(created.id);
    if (!approved) {
      errorText.value = approveFailedText;
      return;
    }
    emit("approved", approved.id, approved.rootPath);
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}
</script>

<style scoped>
.workspace-required-card {
  width: 100%;
}
.workspace-required-card__header {
  display: flex;
  align-items: center;
  gap: 6px;
}
.workspace-required-card__actions {
  padding: 8px 16px;
}
</style>
