<template>
  <aside
    class="workspace-sidebar"
    :aria-label="te('workspaceChat.sidebar.region') ? t('workspaceChat.sidebar.region') : 'Chat workspaces'"
  >
    <!-- Zone 1: fixed global navigation (PRD §10.1) -->
    <div class="sidebar-global-nav">
      <button
        type="button"
        class="global-nav-button primary-action"
        data-testid="workspace-new-chat"
        @click="emit('new-chat')"
      >
        <v-icon icon="mdi-plus" size="18" aria-hidden="true" />
        <span>{{ t('workspaceChat.newChat') || 'New chat' }}</span>
      </button>
      <div class="global-nav-search">
        <v-text-field
          v-model="searchModel"
          density="compact"
          variant="outlined"
          hide-details
          prepend-inner-icon="mdi-magnify"
          :aria-label="t('workspaceChat.search.placeholder') || 'Search conversations'"
          :placeholder="t('workspaceChat.search.placeholder') || 'Search conversations'"
          data-testid="workspace-search"
        />
      </div>
      <button
        type="button"
        class="global-nav-button"
        :class="{ active: isRouteActive('/schedule/list') }"
        data-testid="workspace-automations"
        :aria-current="isRouteActive('/schedule/list') ? 'page' : undefined"
        @click="goTo('/schedule/list')"
      >
        <v-icon icon="mdi-clock-fast" size="18" aria-hidden="true" />
        <span>{{ t('workspaceChat.automations') || 'Automations' }}</span>
      </button>
      <button
        type="button"
        class="global-nav-button"
        :class="{ active: isRouteActive('/insights') }"
        data-testid="workspace-insights"
        :aria-current="isRouteActive('/insights') ? 'page' : undefined"
        @click="goTo('/insights')"
      >
        <v-icon icon="mdi-chart-box-outline" size="18" aria-hidden="true" />
        <span>{{ t('workspaceChat.insights') || 'Insights' }}</span>
      </button>
      <button
        type="button"
        class="global-nav-button"
        :class="{ active: isRouteActive('/knowledge/library') }"
        data-testid="workspace-knowledge-library"
        :aria-current="isRouteActive('/knowledge/library') ? 'page' : undefined"
        @click="goTo('/knowledge/library')"
      >
        <v-icon icon="mdi-book-open-variant" size="18" aria-hidden="true" />
        <span>{{ t('workspaceChat.knowledgeLibrary') || 'Knowledge Library' }}</span>
      </button>
      <button
        type="button"
        class="global-nav-button"
        :class="{ active: isRouteActive('/plugins/management') }"
        data-testid="workspace-plugins"
        :aria-current="isRouteActive('/plugins/management') ? 'page' : undefined"
        @click="goTo('/plugins/management')"
      >
        <v-icon icon="mdi-puzzle" size="18" aria-hidden="true" />
        <span>{{ t('workspaceChat.plugins') || 'Plugins' }}</span>
      </button>
    </div>

    <!-- Zone 2: independently scrollable workspace hierarchy (PRD §10.2) -->
    <nav
      class="sidebar-tree"
      role="tree"
      :aria-label="t('workspaceChat.sidebar.region') || 'Chat workspaces'"
      data-testid="workspace-tree"
      @keydown="onTreeKeydown"
    >
      <!-- Sidebar project actions FR-05: pinned project folders. Rendered only
           while at least one visible project is pinned, directly above the
           Project section, with its own independent collapse toggle. -->
      <div
        v-if="pinnedGroups.length > 0"
        class="pinned-section"
        data-testid="workspace-pinned-section"
      >
        <div class="tree-header" data-testid="workspace-pinned-header">
          <span class="tree-header-label">
            {{ t('workspaceChat.sidebar.pinned') || 'Pinned' }}
          </span>
          <span class="tree-header-actions">
            <v-btn
              icon
              variant="text"
              size="x-small"
              class="tree-header-btn"
              :aria-expanded="showPinnedSection"
              :aria-label="
                showPinnedSection
                  ? (t('workspaceChat.sidebar.collapsePinned') || 'Collapse pinned projects')
                  : (t('workspaceChat.sidebar.expandPinned') || 'Expand pinned projects')
              "
              :disabled="hasSearchQuery"
              data-testid="workspace-pinned-collapse"
              @click="pinnedCollapsed = !pinnedCollapsed"
            >
              <v-icon
                :icon="showPinnedSection ? 'mdi-chevron-up' : 'mdi-chevron-down'"
                size="16"
                aria-hidden="true"
              />
            </v-btn>
          </span>
        </div>
        <template v-if="showPinnedSection">
          <AiChatWorkspaceFolderGroup
            v-for="group in pinnedGroups"
            :key="group.workspaceKey"
            :group="group"
            :pinned="true"
            :creating-chat="(creatingChatWorkspaceKeys ?? []).includes(group.workspaceKey)"
            :chat-route-active="chatRouteActive"
            @toggle-collapse="workspaceStore.toggleWorkspaceCollapsed($event)"
            @select-conversation="emit('select', $event)"
            @rename-conversation="emit('rename', $event)"
            @new-chat="emit('new-chat-in-project', $event)"
            @open-folder="emit('open-project-folder', $event)"
            @toggle-pin="onTogglePin"
            @delete-project="emit('delete-project', $event)"
          />
        </template>
      </div>

      <!-- BUGFIX 2026-11-02: visible section header with manual refresh + tree
           collapse so users can re-project the folder list on demand (e.g.
           after Run Now on a schedule task assigned a workspace while the
           events were missed). -->
      <div class="tree-header" data-testid="workspace-tree-header">
        <span class="tree-header-label">
          {{ t('workspaceChat.sidebar.projects') || 'Project' }}
        </span>
        <span class="tree-header-actions">
          <v-btn
            icon
            variant="text"
            size="x-small"
            class="tree-header-btn"
            :loading="treeRefreshing"
            :aria-label="t('workspaceChat.sidebar.refresh') || 'Refresh projects'"
            data-testid="workspace-tree-refresh"
            @click="refreshTree"
          >
            <v-icon icon="mdi-refresh" size="16" aria-hidden="true" />
          </v-btn>
          <v-btn
            icon
            variant="text"
            size="x-small"
            class="tree-header-btn"
            :aria-expanded="showTreeSection"
            :aria-label="
              showTreeSection
                ? (t('workspaceChat.sidebar.collapse') || 'Collapse projects')
                : (t('workspaceChat.sidebar.expand') || 'Expand projects')
            "
            :disabled="hasSearchQuery"
            data-testid="workspace-tree-collapse"
            @click="treeCollapsed = !treeCollapsed"
          >
            <v-icon
              :icon="showTreeSection ? 'mdi-chevron-up' : 'mdi-chevron-down'"
              size="16"
              aria-hidden="true"
            />
          </v-btn>
        </span>
      </div>
      <p v-if="bootstrapError" class="sidebar-message error" role="alert">
        {{ t('workspaceChat.sidebar.loadError') || 'Failed to load workspaces' }}
        <button type="button" class="inline-action" @click="emit('retry')">
          {{ t('common.retry') || 'Retry' }}
        </button>
      </p>
      <p
        v-else-if="visibleGroups.length === 0 && visibleUnassigned.length === 0"
        class="sidebar-message"
      >
        {{ t('workspaceChat.sidebar.empty') || 'No conversations yet' }}
      </p>

      <template v-if="showTreeSection">
        <AiChatWorkspaceFolderGroup
          v-for="group in unpinnedGroups"
          :key="group.workspaceKey"
          :group="group"
          :pinned="false"
          :creating-chat="(creatingChatWorkspaceKeys ?? []).includes(group.workspaceKey)"
          :chat-route-active="chatRouteActive"
          @toggle-collapse="workspaceStore.toggleWorkspaceCollapsed($event)"
          @select-conversation="emit('select', $event)"
          @rename-conversation="emit('rename', $event)"
          @new-chat="emit('new-chat-in-project', $event)"
          @open-folder="emit('open-project-folder', $event)"
          @toggle-pin="onTogglePin"
          @delete-project="emit('delete-project', $event)"
        />

      <section
        v-if="showTreeSection && visibleUnassigned.length > 0"
        class="workspace-group"
        aria-label="Unassigned"
      >
        <button
          type="button"
          class="group-header"
          role="treeitem"
          data-nav-row="unassigned"
          :aria-expanded="!unassignedCollapsed"
          :aria-label="t('workspaceChat.sidebar.unassigned') || 'Other chats'"
          @click="unassignedCollapsed = !unassignedCollapsed"
        >
          <v-icon
            :icon="unassignedCollapsed ? 'mdi-chevron-right' : 'mdi-chevron-down'"
            size="16"
            aria-hidden="true"
          />
          <v-icon icon="mdi-folder-outline" size="16" aria-hidden="true" />
          <span class="group-name">
            {{ t('workspaceChat.sidebar.unassigned') || 'Other chats' }}
          </span>
          <span
            v-if="unassignedAttentionCount > 0"
            class="group-attention"
            :aria-label="
              t('workspaceChat.sidebar.needsAttentionCount', {
                count: unassignedAttentionCount,
              }) ||
              `${unassignedAttentionCount} need attention`
            "
          >
            {{ unassignedAttentionCount }}
          </span>
        </button>
        <ul v-if="!unassignedCollapsed" class="conversation-list">
          <li
            v-for="conversation in visibleUnassigned"
            :key="conversation.conversationId"
            class="conversation-item"
          >
            <button
              type="button"
              class="conversation-row"
              :data-testid="`workspace-conversation-${conversation.conversationId}`"
              data-nav-row="conversation"
              role="treeitem"
              :aria-level="1"
              :aria-selected="isSelected(conversation)"
              :class="{ selected: isSelected(conversation) }"
              :aria-current="
                isSelected(conversation) && chatRouteActive
                  ? 'true'
                  : undefined
              "
              @click="emit('select', conversation.conversationId)"
            >
              <WorkspaceStatusIndicator
                :visual="statusVisual(conversation)"
                class="row-indicator"
              />
              <span class="row-main">
                <span class="row-title" :title="conversation.title">
                  {{ conversation.title || (t('workspaceChat.newChat') || 'New chat') }}
                </span>
                <span class="row-preview">{{ conversation.preview }}</span>
              </span>
              <span v-if="conversation.unread" class="unread-dot" />
            </button>
            <v-menu>
              <template #activator="{ props: menuProps }">
                <button
                  type="button"
                  class="row-menu-button"
                  v-bind="menuProps"
                  :data-testid="`workspace-row-menu-${conversation.conversationId}`"
                  :aria-label="t('workspaceChat.renameDialog.menuButtonLabel') || 'Conversation actions'"
                  @click.stop
                >
                  <v-icon icon="mdi-dots-horizontal" size="16" aria-hidden="true" />
                </button>
              </template>
              <v-list density="compact" role="menu">
                <v-list-item
                  role="menuitem"
                  :title="t('workspaceChat.renameDialog.renameAction') || 'Rename chat'"
                  prepend-icon="mdi-pencil-outline"
                  :data-testid="`workspace-row-rename-${conversation.conversationId}`"
                  @click="emit('rename', conversation.conversationId)"
                />
              </v-list>
            </v-menu>
          </li>
        </ul>
      </section>
      </template>
    </nav>

    <!-- Zone 3: fixed account zone (PRD §10.1) -->
    <div class="sidebar-footer">
      <AccountMenu />
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref, nextTick } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";
import WorkspaceStatusIndicator from "./WorkspaceStatusIndicator.vue";
import AiChatWorkspaceFolderGroup from "./AiChatWorkspaceFolderGroup.vue";
import AccountMenu from "@/views/components/appShell/AccountMenu.vue";
import {
  conversationStatusVisual,
  type ConversationStatusVisual,
} from "./workspaceStatusUtil";
import { workspaceGroupAttentionCount } from "./workspaceGroupPresentation";
import { enqueueRoutePush } from "@/views/utils/enqueueRoutePush";

/**
 * Sidebar project actions FR-02.4 / TODO-04: the folders whose per-project
 * new chat is in flight — each of those `+` buttons stays disabled until its
 * own creation settles.
 */
defineProps<{
  creatingChatWorkspaceKeys?: readonly string[];
}>();

const emit = defineEmits<{
  (e: "select", conversationId: string): void;
  (e: "new-chat"): void;
  (e: "retry"): void;
  /** Chat-titles FR-06: row-scoped rename (targets THIS row's conversation). */
  (e: "rename", conversationId: string): void;
  /** Sidebar project actions FR-02 / FR-04 / FR-06: folder-scoped intents. */
  (e: "new-chat-in-project", workspaceKey: string): void;
  (e: "open-project-folder", workspaceKey: string): void;
  (e: "delete-project", workspaceKey: string): void;
}>();

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const workspaceStore = useChatWorkspaceStore();

const searchModel = computed({
  get: () => workspaceStore.searchQuery,
  set: (value: string) => {
    workspaceStore.searchQuery = value;
  },
});

/** Every visible project folder (pinned + unpinned) — drives the empty state. */
const visibleGroups = computed(() => workspaceStore.visibleWorkspaceGroups);
/** FR-05.3: the two partitions render in separate sections, never twice. */
const pinnedGroups = computed(() => workspaceStore.pinnedWorkspaceGroups);
const unpinnedGroups = computed(() => workspaceStore.unpinnedWorkspaceGroups);
const visibleUnassigned = computed(() => workspaceStore.visibleUnassigned);
const bootstrapError = computed(() => workspaceStore.bootstrapError);

/** Whether the "Other chats" (unassigned) folder is collapsed. Defaults to
 * collapsed so unassigned chats are hidden until the user expands it. */
const unassignedCollapsed = ref(true);

/**
 * BUGFIX 2026-11-02: visible Project header state — the whole tree can be
 * folded to a header (local fold, never disables the keyboard nav data), and
 * the refresh button re-runs the authoritative bootstrap on demand.
 */
const treeCollapsed = ref(false);
const treeRefreshing = ref(false);

/** FR-05.3: the Pinned section folds independently of the Project tree. */
const pinnedCollapsed = ref(false);

/**
 * TODO-09: a query reveals matches EVERYWHERE. The store already forces each
 * folder open while searching, but a folded Pinned or Project section used to
 * unmount every folder inside it, so a query could match a chat and reveal
 * nothing. While searching, both sections render expanded and their fold
 * controls are inert; the user's fold preferences are never overwritten, so
 * clearing the query restores them.
 */
const hasSearchQuery = computed(() => workspaceStore.searchQuery.trim().length > 0);
const showPinnedSection = computed(
  () => hasSearchQuery.value || !pinnedCollapsed.value
);
const showTreeSection = computed(
  () => hasSearchQuery.value || !treeCollapsed.value
);

/**
 * TODO-10: pin/unpin moves the folder to another rendered section, so the
 * control that had focus (the menu activator the menu returns focus to) is
 * unmounted with it and focus fell to the document body. Focus follows the
 * folder: after the move, its menu activator (else its header) is focused —
 * only when the move actually left focus stranded outside the tree.
 */
function onTogglePin(workspaceKey: string): void {
  workspaceStore.toggleWorkspacePinned(workspaceKey);
  void nextTick(() => {
    const active = document.activeElement;
    const tree = document.querySelector<HTMLElement>('[data-testid="workspace-tree"]');
    if (active instanceof HTMLElement && tree?.contains(active)) return;
    const moved = document.querySelector<HTMLElement>(
      `[data-testid="workspace-group-menu-${workspaceKey}"]`
    );
    const header = document.querySelector<HTMLElement>(
      `button[data-nav-row="group"][data-workspace-key="${workspaceKey}"]`
    );
    (moved ?? header)?.focus();
  });
}

async function refreshTree(): Promise<void> {
  if (treeRefreshing.value) return;
  treeRefreshing.value = true;
  try {
    await workspaceStore.bootstrap();
  } finally {
    treeRefreshing.value = false;
  }
}

const unassignedAttentionCount = computed<number>(() =>
  workspaceGroupAttentionCount({ conversations: visibleUnassigned.value })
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

function goTo(path: string): void {
  void enqueueRoutePush(router, path);
}

/**
 * Active global-route state (design §7.4): the current center route gets an
 * accessible aria-current="page" plus the selected visual. Conversation
 * selection stays a separate concept and never mirrors this state.
 */
function isRouteActive(path: string): boolean {
  const current = route.path;
  return current === path || current.startsWith(`${path}/`);
}

/**
 * Whether the chat center is the CURRENT center route (PRD §11.4/§19.1,
 * FR-SHELL-008): the retained selected conversation keeps `aria-selected`
 * everywhere, but it may expose `aria-current` only while chat is actually
 * the active surface — an inner route must never share "current" with a
 * conversation.
 */
const chatRouteActive = computed(() => route.name === "AI_Chat_Workspace");

/**
 * Roving keyboard model (FR-038, design §22.1; project actions FR-07.3):
 * ArrowUp/Down move between rows in DOM order — pinned folders and their
 * conversations precede project folders and Other chats automatically —
 * ArrowRight expands a folder and ArrowLeft collapses it (on a conversation
 * ArrowLeft returns focus to its nearest preceding header); Enter selects
 * (native button). The `+` / `...` action buttons carry no data-nav-row and
 * are therefore never part of this chain.
 */
function onTreeKeydown(event: KeyboardEvent): void {
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
    return;
  }
  // TODO-10: a key another control already handled (Vuetify's menu activator
  // opens its menu on ArrowDown/ArrowUp) is not the tree's to reinterpret.
  if (event.defaultPrevented) return;
  const tree = event.currentTarget as HTMLElement;
  const rows = Array.from(
    tree.querySelectorAll<HTMLElement>("button[data-nav-row]")
  );
  const active = document.activeElement as HTMLElement | null;
  const index = active ? rows.indexOf(active) : -1;
  if (index === -1) {
    // Focus on the tree itself: arrows enter the roving chain. Focus on a
    // SIBLING CONTROL inside the tree (folder `+`, menu activator, header
    // buttons): the control owns its keys — never yank focus to the first row.
    if (active !== tree) return;
    if (rows.length > 0 && event.key !== "ArrowLeft") {
      event.preventDefault();
      rows[0].focus();
    }
    return;
  }
  const row = rows[index];
  if (!row) return;

  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    moveTreeFocus(event, rows, index);
    return;
  }
  applyRowHorizontalKey(event, row, rows, index);
}

/** ArrowUp/ArrowDown: focus the adjacent row in the roving chain. */
function moveTreeFocus(
  event: KeyboardEvent,
  rows: HTMLElement[],
  index: number
): void {
  event.preventDefault();
  const next = index + (event.key === "ArrowDown" ? 1 : -1);
  if (next >= 0 && next < rows.length) {
    rows[next].focus();
  }
}

/** ArrowRight expands a folder, ArrowLeft collapses it (or returns focus). */
function applyRowHorizontalKey(
  event: KeyboardEvent,
  row: HTMLElement,
  rows: HTMLElement[],
  index: number
): void {
  const expand = event.key === "ArrowRight";
  const workspaceKey = row.dataset.workspaceKey;
  if (row.dataset.navRow === "group" && workspaceKey) {
    event.preventDefault();
    if (expand) workspaceStore.expandWorkspace(workspaceKey);
    else workspaceStore.collapseWorkspace(workspaceKey);
    return;
  }
  if (row.dataset.navRow === "unassigned") {
    event.preventDefault();
    unassignedCollapsed.value = !expand;
    return;
  }
  if (!expand && row.dataset.navRow === "conversation") {
    event.preventDefault();
    focusPrecedingHeader(rows, index);
  }
}

/** ArrowLeft on a conversation focuses its nearest preceding folder header. */
function focusPrecedingHeader(rows: HTMLElement[], index: number): void {
  for (let i = index - 1; i >= 0; i -= 1) {
    const navRow = rows[i].dataset.navRow;
    if (navRow === "group" || navRow === "unassigned") {
      rows[i].focus();
      return;
    }
  }
}
</script>


<style scoped>
.workspace-sidebar {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 260px;
  max-width: 340px;
  border-right: 1px solid rgba(var(--v-border-color, 0, 0, 0), 0.12);
  background: rgb(var(--v-theme-surface));
}

.sidebar-global-nav {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 10px 6px;
  flex-shrink: 0;
}

.global-nav-button {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: rgba(var(--v-theme-on-surface), 0.85);
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}

.global-nav-button:hover {
  background: rgba(var(--v-theme-on-surface), 0.06);
}

.global-nav-button.active {
  background: rgba(var(--v-theme-primary), 0.16);
  color: rgb(var(--v-theme-primary));
  font-weight: 600;
}

.global-nav-button.primary-action {
  background: rgba(var(--v-theme-primary), 0.12);
  color: rgb(var(--v-theme-primary));
  font-weight: 600;
}

.global-nav-button:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}

.sidebar-tree {
  flex: 1;
  overflow-y: auto;
  padding: 14px 6px 4px;
  margin-top: 8px;
  border-top: 1px solid rgba(var(--v-border-color, 0, 0, 0), 0.1);
}

/* Visible tree section header with manual refresh + fold (bugfix 2026-11-02). */
.tree-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 8px 6px;
}

.tree-header-label {
  font-size: 0.8rem;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  opacity: 0.85;
}

.tree-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.tree-header-btn {
  opacity: 0.7;
}

.tree-header-btn:hover {
  opacity: 1;
}

/* Sidebar project actions FR-05.3: the Pinned section sits above Project. */
.pinned-section {
  margin-bottom: 6px;
}

.sidebar-footer {
  flex-shrink: 0;
  border-top: 1px solid rgba(var(--v-border-color, 0, 0, 0), 0.12);
  padding: 6px 10px;
}

.sidebar-message {
  font-size: 12px;
  color: rgba(var(--v-theme-on-surface), 0.6);
  padding: 10px 8px;
}

.sidebar-message.error {
  color: rgb(var(--v-theme-error));
}

.inline-action {
  border: none;
  background: none;
  color: rgb(var(--v-theme-primary));
  cursor: pointer;
  font-size: 12px;
  text-decoration: underline;
  padding: 0 4px;
}

@media (prefers-reduced-motion: reduce) {
  .global-nav-button {
    transition: none;
  }
}
</style>

<style scoped src="./workspaceTreeRows.css"></style>

