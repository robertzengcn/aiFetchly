<template>
  <section
    class="workspace-group"
    :data-testid="`workspace-group-${group.workspaceKey}`"
  >
    <!-- FR-01/FR-07: the header button stays the ONLY data-nav-row; the
         hover-revealed + / ... actions are DOM siblings, never nested. -->
    <div class="group-header-row" :class="{ 'menu-open': menuOpen }">
      <button
        type="button"
        class="group-header"
        role="treeitem"
        data-nav-row="group"
        :data-workspace-key="group.workspaceKey"
        :aria-expanded="!group.collapsed"
        :aria-label="displayName"
        @click="emit('toggle-collapse', group.workspaceKey)"
      >
        <v-icon
          :icon="group.collapsed ? 'mdi-chevron-right' : 'mdi-chevron-down'"
          size="16"
          aria-hidden="true"
        />
        <span class="group-name" :title="displayName">
          {{ displayName }}
        </span>
        <span
          v-if="attentionCount > 0"
          class="group-attention"
          :aria-label="attentionAriaLabel"
        >
          {{ attentionCount }}
        </span>
      </button>

      <div class="group-actions">
        <button
          type="button"
          class="group-action-button"
          :disabled="!hasRootPath || creatingChat"
          :title="newChatLabel"
          :aria-label="newChatLabel"
          :data-testid="`workspace-group-new-chat-${group.workspaceKey}`"
          @click.stop="emit('new-chat', group.workspaceKey)"
        >
          <v-icon icon="mdi-plus" size="16" aria-hidden="true" />
        </button>

        <v-menu v-model="menuOpen">
          <template #activator="{ props: menuProps }">
            <button
              type="button"
              class="group-action-button"
              v-bind="menuProps"
              :title="moreActionsLabel"
              :aria-label="moreActionsLabel"
              :data-testid="`workspace-group-menu-${group.workspaceKey}`"
              @click.stop
            >
              <v-icon icon="mdi-dots-horizontal" size="16" aria-hidden="true" />
            </button>
          </template>
          <v-list density="compact" role="menu">
            <v-list-item
              role="menuitem"
              :disabled="!hasRootPath"
              :title="showInExplorerLabel"
              prepend-icon="mdi-folder-open-outline"
              :data-testid="`workspace-group-open-folder-${group.workspaceKey}`"
              @click="emit('open-folder', group.workspaceKey)"
            />
            <v-list-item
              role="menuitem"
              :title="pinActionLabel"
              :prepend-icon="pinned ? 'mdi-pin-off-outline' : 'mdi-pin-outline'"
              :data-testid="`workspace-group-pin-${group.workspaceKey}`"
              @click="emit('toggle-pin', group.workspaceKey)"
            />
            <v-divider />
            <v-list-item
              role="menuitem"
              class="text-error"
              :title="deleteProjectLabel"
              prepend-icon="mdi-delete-outline"
              :data-testid="`workspace-group-delete-${group.workspaceKey}`"
              @click="emit('delete-project', group.workspaceKey)"
            />
          </v-list>
        </v-menu>
      </div>
    </div>

    <ul v-if="!group.collapsed" class="conversation-list">
      <li
        v-for="conversation in group.conversations"
        :key="conversation.conversationId"
        class="conversation-item"
      >
        <button
          type="button"
          class="conversation-row"
          :class="{ selected: isSelected(conversation) }"
          :data-testid="`workspace-conversation-${conversation.conversationId}`"
          data-nav-row="conversation"
          role="treeitem"
          :aria-level="2"
          :aria-selected="isSelected(conversation)"
          :aria-current="
            isSelected(conversation) && chatRouteActive ? 'true' : undefined
          "
          @click="emit('select-conversation', conversation.conversationId)"
        >
          <WorkspaceStatusIndicator
            :visual="statusVisual(conversation)"
            class="row-indicator"
          />
          <span class="row-main">
            <span class="row-title" :title="conversation.title">
              {{ conversation.title || newChatFallback }}
            </span>
            <span class="row-preview">{{ conversation.preview }}</span>
          </span>
          <span
            v-if="conversation.unread"
            class="unread-dot"
            :aria-label="unreadLabel"
          />
        </button>
        <v-menu>
          <template #activator="{ props: menuProps }">
            <button
              type="button"
              class="row-menu-button"
              v-bind="menuProps"
              :data-testid="`workspace-row-menu-${conversation.conversationId}`"
              :aria-label="rowMenuLabel"
              @click.stop
            >
              <v-icon icon="mdi-dots-horizontal" size="16" aria-hidden="true" />
            </button>
          </template>
          <v-list density="compact" role="menu">
            <v-list-item
              role="menuitem"
              :title="renameActionLabel"
              prepend-icon="mdi-pencil-outline"
              :data-testid="`workspace-row-rename-${conversation.conversationId}`"
              @click="emit('rename-conversation', conversation.conversationId)"
            />
          </v-list>
        </v-menu>
      </li>
    </ul>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { VisibleWorkspaceGroup } from "@/views/store/chatWorkspace";
import WorkspaceStatusIndicator from "./WorkspaceStatusIndicator.vue";
import {
  conversationStatusVisual,
  type ConversationStatusVisual,
} from "./workspaceStatusUtil";
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";
import {
  workspaceGroupAttentionCount,
  workspaceGroupDisplayName,
} from "./workspaceGroupPresentation";

/**
 * One project folder in the workspace sidebar (project-folder-actions design
 * §7.1): header row, hover-revealed `+` / `...` actions, project overflow menu
 * and the conversation list. Used identically in the Pinned and Project
 * sections so markup, ARIA and test ids have a single source of truth.
 *
 * The parent owns every side effect — this component only emits intents.
 */
const props = defineProps<{
  group: VisibleWorkspaceGroup;
  /** Pinned folders show "Unpin Project" instead of "Pin Project". */
  pinned: boolean;
  /** True while a new chat is being created in THIS folder (disables `+`). */
  creatingChat?: boolean;
  /** Whether the chat center is the active route (aria-current on rows). */
  chatRouteActive: boolean;
}>();

const emit = defineEmits<{
  (e: "toggle-collapse", workspaceKey: string): void;
  (e: "select-conversation", conversationId: string): void;
  (e: "rename-conversation", conversationId: string): void;
  (e: "new-chat", workspaceKey: string): void;
  (e: "open-folder", workspaceKey: string): void;
  (e: "toggle-pin", workspaceKey: string): void;
  (e: "delete-project", workspaceKey: string): void;
}>();

const { t } = useI18n();
const workspaceStore = useChatWorkspaceStore();

/** FR-03.2: keeps the hover actions visible while the menu is open. */
const menuOpen = ref(false);

const displayName = computed<string>(() =>
  workspaceGroupDisplayName(
    props.group,
    t("workspaceChat.sidebar.workspace") || "Workspace"
  )
);

const attentionCount = computed<number>(() =>
  workspaceGroupAttentionCount(props.group)
);

const attentionAriaLabel = computed<string>(
  () =>
    t("workspaceChat.sidebar.needsAttentionCount", {
      count: attentionCount.value,
    }) || `${attentionCount.value} need attention`
);

/** FR-02.2 / FR-03.3: legacy rows without a resolvable folder cannot be
 * opened or bound — `+` and "Show in File Explorer" are disabled. */
const hasRootPath = computed<boolean>(
  () => props.group.canonicalRootPath !== null
);

const newChatLabel = computed<string>(() =>
  hasRootPath.value
    ? t("workspaceChat.sidebar.newChatInProject", {
        project: displayName.value,
      }) || `New chat in ${displayName.value}`
    : t("workspaceChat.sidebar.newChatInProjectUnavailable") ||
      "This project has no folder on disk."
);

const moreActionsLabel = computed<string>(
  () =>
    t("workspaceChat.sidebar.projectActions", {
      project: displayName.value,
    }) || `Project actions for ${displayName.value}`
);

const showInExplorerLabel = computed<string>(
  () => t("workspaceChat.sidebar.showInFileExplorer") || "Show in File Explorer"
);

const pinActionLabel = computed<string>(() =>
  props.pinned
    ? t("workspaceChat.sidebar.unpinProject") || "Unpin Project"
    : t("workspaceChat.sidebar.pinProject") || "Pin Project"
);

const deleteProjectLabel = computed<string>(
  () => t("workspaceChat.sidebar.deleteProject") || "Delete project"
);

const newChatFallback = computed<string>(
  () => t("workspaceChat.newChat") || "New chat"
);

const unreadLabel = computed<string>(
  () => t("workspaceChat.status.completedUnread") || "Completed, unread"
);

const rowMenuLabel = computed<string>(
  () =>
    t("workspaceChat.renameDialog.menuButtonLabel") || "Conversation actions"
);

const renameActionLabel = computed<string>(
  () => t("workspaceChat.renameDialog.renameAction") || "Rename chat"
);

function isSelected(conversation: WorkspaceConversationSummary): boolean {
  return workspaceStore.selectedConversationId === conversation.conversationId;
}

function statusVisual(
  conversation: WorkspaceConversationSummary
): ConversationStatusVisual {
  return conversationStatusVisual({
    runtimeStatus: conversation.runtimeStatus,
    attention: conversation.attention,
    unread: conversation.unread,
  });
}
</script>

<style scoped src="./workspaceTreeRows.css"></style>
