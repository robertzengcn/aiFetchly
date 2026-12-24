# Sidebar Project Folder Actions & Pinning — Technical Design

- **Status:** Proposed — awaiting review and approval before implementation.
- **Date:** 2026-12-09 (Asia/Shanghai)
- **Companion PRD:** [Product Requirements](2026-12-09-sidebar-project-folder-actions-prd.md)
- **Architectural Constraints:** Electron context isolation + preload channel whitelist, Three-Layer DB Architecture (`IPC -> Module -> Model`), strict Zod v4 IPC boundary validation, zero `any` types, mandatory UI tests (`yarn test:components`), mandatory 6-locale i18n.

---

## 1. Approaches Considered & Architectural Decisions

Before detailing each layer, this section records the key technical tradeoffs evaluated against the existing AiFetchly codebase.

### 1.1 Pinning Storage: `localStorage` vs. SQLite Table

| Approach | Tradeoffs | Decision |
| --- | --- | --- |
| **A. `localStorage` in `useChatWorkspaceStore` (Recommended)** | Matches the exact persistence mechanism already used for `collapsedWorkspaceKeys` (`aiChatWorkspace.collapsedWorkspaces`) and inspector prefs (`aiChatWorkspace.inspector`). Zero DB schema migration, zero IPC round-trip latency (instant UI toggle), naturally ignores stale keys not present in `workspaces`. | **Selected** |
| **B. New SQLite column / table** | Requires a TypeORM entity + migration + 2 new IPC channels + bootstrap payload changes, for a purely local UI ordering preference that is not tied to any conversation content or runtime execution. | Rejected (unnecessary complexity) |

### 1.2 "Show in File Explorer" IPC Payload: `workspaceKey` vs. Raw Path

| Approach | Tradeoffs | Decision |
| --- | --- | --- |
| **A. Send `{ workspaceKey }`; main resolves `canonicalRootPath` from DB (Recommended)** | Enforces renderer-sandbox trust boundary (same pattern as `AI_PORTABLE_WORKSPACE_MEMORY_REVEAL_FILE` / FR-055): renderer can never instruct main to open arbitrary filesystem locations. Main validates `fs.stat(dir).isDirectory()` before launching the OS file manager. | **Selected** |
| **B. Send raw `canonicalRootPath` from renderer** | Weakens Electron IPC security boundary by turning the handler into an arbitrary path opener. | Rejected (security) |

### 1.3 Per-Project New Chat

Reuse the existing `AI_WORKSPACE_SET` channel. The project-specific request carries `expectedWorkspaceKey` and optional `inheritProjectApproval`. Main validates the canonical directory, checks current approval, and commits the binding and conversation projection together. The summary notification is best-effort after commit. The renderer selects the conversation after this call returns. The manual workspace picker continues to use `AI_WORKSPACE_SET` and `AI_WORKSPACE_APPROVE` for explicit folder approval.

### 1.4 Project Folder Template Sharing: Extracted Subcomponent vs. Inline Duplication

| Approach | Tradeoffs | Decision |
| --- | --- | --- |
| **A. Extract `AiChatWorkspaceFolderGroup.vue` (Recommended)** | Renders one `WorkspaceGroupSummary` (header row, hover `+` / `...` actions, overflow menu, attention badge, conversation list). Used identically in both the **Pinned** section and the **Project** section — single source of truth for markup, styling, ARIA attributes, and `data-testid`s. | **Selected** |
| **B. Duplicate the `<section>` template twice in `AiChatWorkspaceSidebar.vue`** | Doubles ~120 lines of template and invites behavioral drift between pinned and unpinned folders. | Rejected (maintainability) |

---

## 2. Authoritative Source Map

### New Files

| File | Responsibility |
| --- | --- |
| `src/views/components/aiChatWorkspace/AiChatWorkspaceFolderGroup.vue` | Reusable sidebar project folder row + hover `+` / `...` actions + project overflow menu + conversation list. |
| `src/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue` | Confirmation dialog for deleting a project from AiFetchly (with explicit disk-safety notice, loading state, and inline error alert). |
| `src/utils/openDirectoryInExplorer.ts` | Cross-platform main-process helper to open a validated directory in File Explorer / Finder / Linux file manager (injectable deps for unit tests). |
| `test/vitest/main/components/AiChatProjectDeleteDialog.test.ts` | Component unit tests for the delete confirmation dialog. |
| `test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts` | Main-process unit tests for `open-project-folder`, `delete-project`, busy-run atomicity, disk-safety verification, and Zod validation. |

### Modified Files

| File | Changes |
| --- | --- |
| `src/config/channellist.ts` | Add `AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER` and `AI_CHAT_WORKSPACE_DELETE_PROJECT`. |
| `src/preload.ts` | Import and add both new channels to the `invoke` whitelist. |
| `src/entityTypes/aiChatWorkspaceTypes.ts` | Add `OpenProjectFolderRequest`, `OpenProjectFolderResponse`, `DeleteProjectRequest`, `DeleteProjectResponse`. |
| `src/schemas/ipc/aiChatWorkspace.ts` | Add `workspaceKeySchema`, `openProjectFolderRequestSchema`, `deleteProjectRequestSchema`. |
| `src/model/Workspace.model.ts` | Add `findLatestByWorkspaceKey(workspaceKey)` (ordered by `createdAt DESC, id DESC`, preferring non-revoked rows with `canonicalRootPath`). |
| `src/modules/WorkspaceModule.ts` | Add `resolveCanonicalPathByWorkspaceKey(workspaceKey)` delegating to `WorkspaceModel`. |
| `src/modules/AIChatConversationModule.ts` | Add `listConversationIdsByWorkspaceKey(workspaceKey)` (using the exact same newest-binding + projection rule as `getWorkspaceSidebar`). Tighten `getWorkspaceSidebar` binding order to `{ createdAt: "DESC", id: "DESC" }` for deterministic tie-breaking. |
| `src/main-process/communication/ai-chat-workspace-ipc.ts` | Register `AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER` and `AI_CHAT_WORKSPACE_DELETE_PROJECT` handlers (no AI gate, strict Zod validation, atomic busy-run pre-check, zero filesystem deletes). |
| `src/views/api/aiChatWorkspace.ts` | Add `openProjectFolder(workspaceKey)` and `deleteProject(workspaceKey)`. |
| `src/views/store/chatWorkspace.ts` | Add `pinnedWorkspaceKeys` persistence (`aiChatWorkspace.pinnedWorkspaces`), `pinWorkspace`, `unpinWorkspace`, `toggleWorkspacePinned`, `isWorkspacePinned`, `expandWorkspace`, `removeWorkspacePrefs`, `pinnedWorkspaceGroups`, `unpinnedWorkspaceGroups`, and update `upsertLocalConversation` to place workspace-assigned rows directly into their matching group. |
| `src/views/composables/chatWorkspaceSelection.ts` | Extend `createAndSelectWorkspaceChat(targetProject?)` and `ChatWorkspaceSelectionApi.createChat(targetProject?)` to support binding + auto-approving a new chat for a target project folder. |
| `src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue` | Add collapsible **Pinned** section above **Project**, delegate project folder rendering to `AiChatWorkspaceFolderGroup.vue`, emit `new-chat-in-project`, `open-project-folder`, and `delete-project`, and ensure `onTreeKeydown` walks seamlessly across both sections. |
| `src/views/layout/AuthenticatedWorkspaceLayout.vue` | Handle new sidebar events (`new-chat-in-project`, `open-project-folder`, `delete-project`), host `AiChatProjectDeleteDialog`, show error toasts via `showSystemNotice`, and clear selection when deleting the active project. |
| `src/views/lang/{en,zh,es,fr,de,ja}.ts` | Add all new i18n keys under `workspaceChat.sidebar` and `workspaceChat.projectActions` / `workspaceChat.deleteProjectDialog`. |
| `test/vitest/main/components/AiChatWorkspaceSidebar.test.ts` | Extend with tests for hover/focus action buttons, `+` emit, `...` menu actions, Pinned section rendering/collapse/unpin, Other chats exclusion, and roving keyboard navigation across Pinned & Project. |

---

## 3. IPC Contracts, Preload Allowlist & Zod Schemas

### 3.1 Channel Constants (`src/config/channellist.ts`)

```ts
export const AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER =
  "ai-chat-workspace:open-project-folder";
export const AI_CHAT_WORKSPACE_DELETE_PROJECT =
  "ai-chat-workspace:delete-project";
```

Both constants MUST be imported into `src/preload.ts` and added to the `invoke` `validChannels` array alongside `AI_CHAT_WORKSPACE_DELETE`.

### 3.2 Shared Types (`src/entityTypes/aiChatWorkspaceTypes.ts`)

```ts
export interface OpenProjectFolderRequest {
  readonly workspaceKey: string;
}

export interface OpenProjectFolderResponse {
  readonly opened: boolean;
  readonly workspaceKey: string;
}

export interface DeleteProjectRequest {
  readonly workspaceKey: string;
  readonly confirm: true;
  readonly expectedConversationIds: readonly string[];
}

export interface DeleteProjectResponse {
  readonly deleted: true;
  readonly workspaceKey: string;
  readonly deletedConversationIds: readonly string[];
  readonly deletedCount: number;
}
```

### 3.3 Strict Zod v4 Schemas (`src/schemas/ipc/aiChatWorkspace.ts`)

```ts
/**
 * Workspace keys are derived by WorkspaceKeyService (`ws_<32-hex>`), while
 * test fixtures may use short alphanumeric/underscore/hyphen keys.
 */
const workspaceKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-zA-Z0-9_-]+$/, "workspaceKey has invalid characters");

export const openProjectFolderRequestSchema = z
  .object({
    workspaceKey: workspaceKeySchema,
  })
  .strict();

/** Confirmed destructive project deletion — deletes AiFetchly chats only, never disk files. */
export const deleteProjectRequestSchema = z
  .object({
    workspaceKey: workspaceKeySchema,
    confirm: z.literal(true),
    expectedConversationIds: z.array(conversationIdSchema),
  })
  .strict();
```

### 3.4 AI-Gate Policy

Neither channel invokes any LLM or hosted AI capability. Following the existing workspace management policy (`AI_CHAT_WORKSPACE_DELETE`, `AI_WORKSPACE_SET`, `DIALOG_PICK_FOLDER`), **neither handler is AI-gated** — users must always be able to open their local folders and delete their local chat history regardless of plan entitlement.

---

## 4. Main-Process Architecture

All database access strictly follows the **Three-Layer Architecture** (`IPC Handler -> Module -> Model`). No TypeORM repository is ever accessed directly from `ai-chat-workspace-ipc.ts`.

### 4.1 Model & Module Additions

#### `WorkspaceModel.findLatestByWorkspaceKey(workspaceKey: string)`

Located in `src/model/Workspace.model.ts`:
- Queries `WorkspaceEntity` where `{ workspaceKey }` ordered by `{ createdAt: "DESC", id: "DESC" }`.
- Prefers the newest non-revoked row with a non-null `canonicalRootPath`; if none exists, falls back to the newest row with a non-null `canonicalRootPath`, then newest row's `rootPath`.
- Returns `WorkspaceRecord | null` (including `canonicalRootPath: e.canonicalRootPath ?? null` — note: we also verify whether `WorkspaceRecord` exposes `canonicalRootPath`, or return `{ canonicalRootPath: string | null; rootPath: string } | null` from a dedicated `findCanonicalPathByWorkspaceKey(workspaceKey: string): Promise<string | null>` method on `WorkspaceModel` so we don't needlessly widen `WorkspaceRecord`!).
- **Recommended method signature on `WorkspaceModel`:**
  ```ts
  async findCanonicalPathByWorkspaceKey(
    workspaceKey: string
  ): Promise<string | null>
  ```
  Returns `row.canonicalRootPath ?? row.rootPath ?? null` from the best matching row, or `null` if no rows exist for `workspaceKey`.

#### `WorkspaceModule.resolveCanonicalPathByWorkspaceKey(workspaceKey: string)`

Located in `src/modules/WorkspaceModule.ts`:
```ts
async resolveCanonicalPathByWorkspaceKey(
  workspaceKey: string
): Promise<string | null> {
  await this.ensureConnection();
  return this.model().findCanonicalPathByWorkspaceKey(workspaceKey);
}
```

#### `AIChatConversationModule.listConversationIdsByWorkspaceKey(workspaceKey: string)`

Located in `src/modules/AIChatConversationModule.ts`:
- Uses the **exact same effective-membership projection** as `getWorkspaceSidebar()`:
  1. Fetches non-archived `v2-` conversation projections (`p.conversationId.startsWith(V2_CONVERSATION_PREFIX) && !p.archivedAt`).
  2. Fetches all `WorkspaceEntity` rows ordered by `{ createdAt: "DESC", id: "DESC" }` and builds `bindingByConversation` (newest row wins).
  3. Filters projections where `(bindingByConversation.get(p.conversationId)?.workspaceKey ?? p.workspaceKey ?? null) === workspaceKey`.
  4. Returns the matched `conversationId[]`.
- Why this matters: If a conversation previously belonged to Project A and was later switched to Project B, its newest binding is Project B, so deleting Project A will **never** touch that conversation.

### 4.2 Cross-Platform Directory Opener (`src/utils/openDirectoryInExplorer.ts`)

```ts
export interface OpenDirectoryDeps {
  readonly stat?: (targetPath: string) => Promise<{ isDirectory(): boolean }>;
  readonly getPlatform?: () => NodeJS.Platform;
  readonly isWsl?: () => boolean;
  readonly wslPathToWindows?: (linuxPath: string) => string | null;
  readonly openWindows?: (winPath: string) => Promise<string>;
  readonly openWindowsFromWsl?: (winPath: string) => Promise<void>;
  readonly openMac?: (dirPath: string) => Promise<string>;
  readonly openLinux?: (dirPath: string) => Promise<void>;
}

export type OpenDirectoryResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "not_found" | "not_directory" | "open_failed"; readonly message: string };
```

Execution sequence:
1. Validate path is non-empty and absolute (reject relative or `..` traversal as defense in depth).
2. Call `await stat(dirPath)`:
   - On `ENOENT` / error -> `{ ok: false, code: "not_found", message: "Project folder not found on disk." }`
   - If `!stats.isDirectory()` -> `{ ok: false, code: "not_directory", message: "Project path is not a folder." }`
3. Dispatch by platform:
   - `win32`: `openWindowsFile(dirPath)` (uses Electron `shell.openPath` -> opens Windows File Explorer directly at `dirPath`).
   - `darwin`: `openMacFile(dirPath)` (uses Electron `shell.openPath` -> opens macOS Finder at `dirPath`).
   - `linux` + WSL: translate via `wslpath -w` and invoke `openWindowsFileFromWsl(winPath)` (non-blocking Windows host open); fall back to `launchDetachedProcess("xdg-open", [dirPath])`.
   - `linux` (native): `launchDetachedProcess("xdg-open", [dirPath])` (avoids Electron's blocking `shell.openPath` on Linux).
4. Return `{ ok: true }` or `{ ok: false, code: "open_failed", message }`.

### 4.3 IPC Handlers (`src/main-process/communication/ai-chat-workspace-ipc.ts`)

#### Handler 1: `AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER`

```text
Renderer sends { workspaceKey }
  -> Zod parse (openProjectFolderRequestSchema)
  -> WorkspaceModule.resolveCanonicalPathByWorkspaceKey(workspaceKey)
     (if null -> return denied("project_folder_unavailable"))
  -> openDirectoryInExplorer(canonicalPath)
     (if !result.ok -> return denied(result.code))
  -> aiChatQueueCounters.incrementWorkspace("ai_chat_workspace_action_total", {
       capability: "workspace", action: "project_open_folder", outcome: "opened"
     })
  -> return ok({ opened: true, workspaceKey })
```

#### Handler 2: `AI_CHAT_WORKSPACE_DELETE_PROJECT`

1. Validate the workspace key, explicit confirmation and exact membership presented in the dialog.
2. Lock deletion for the project and reserve all members before checking their runtime state. An existing writer or execution that is busy or cannot be verified denies deletion.
3. In a single SQLite write transaction, recheck current membership and durable execution state, retire archive and output scopes, then remove the confirmed members' conversation records. A changed membership, active writer or database failure preserves the whole project.
4. After commit, cancel pending titles and clean up conversation-owned copies in app data whose resolved paths are outside the project. Preserve project files when a cleanup directory overlaps the project in either direction. Report cleanup failures separately with the committed conversation IDs and no additional membership read.


---

## 5. Renderer State Management (`src/views/store/chatWorkspace.ts`)

### 5.1 Pin Persistence

```ts
const PINNED_PREFS_KEY = "aiChatWorkspace.pinnedWorkspaces";

function loadPinnedKeys(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_PREFS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const item of parsed) {
        if (typeof item === "string" && item.length > 0 && !seen.has(item)) {
          seen.add(item);
          out.push(item);
        }
      }
      return out;
    }
  } catch {
    // Storage unavailable or malformed — fall back to empty list.
  }
  return [];
}
```

### 5.2 New Store State & Actions

- `pinnedWorkspaceKeys = ref<string[]>(loadPinnedKeys())`
- `persistPinnedKeys()` (wrapped in `try/catch` like `persistInspector`).
- `isWorkspacePinned(workspaceKey: string): boolean`
- `pinWorkspace(workspaceKey: string): void` — appends `workspaceKey` if not present, persists.
- `unpinWorkspace(workspaceKey: string): void` — filters out `workspaceKey`, persists.
- `toggleWorkspacePinned(workspaceKey: string): void` — toggles pin state.
- `expandWorkspace(workspaceKey: string): void` — removes `workspaceKey` from `collapsedWorkspaceKeys` and persists (no-op if already expanded). Used when creating a new chat inside a collapsed project folder.
- `removeWorkspacePrefs(workspaceKey: string): void` — removes `workspaceKey` from both `pinnedWorkspaceKeys` and `collapsedWorkspaceKeys` and persists. Called after a project is deleted.

### 5.3 Derived Computeds for Pinned vs. Unpinned Groups

```ts
const pinnedWorkspaceGroups = computed(() => {
  const byKey = new Map(
    visibleWorkspaceGroups.value.map((g) => [g.workspaceKey, g])
  );
  const result = [];
  for (const key of pinnedWorkspaceKeys.value) {
    const group = byKey.get(key);
    if (group) result.push(group);
  }
  return result;
});

const unpinnedWorkspaceGroups = computed(() => {
  const pinnedSet = new Set(pinnedWorkspaceKeys.value);
  return visibleWorkspaceGroups.value.filter(
    (g) => !pinnedSet.has(g.workspaceKey)
  );
});
```

Properties guaranteed by this split:
1. **No duplication:** Every group in `visibleWorkspaceGroups` appears in **either** `pinnedWorkspaceGroups` **or** `unpinnedWorkspaceGroups`, never both.
2. **Deterministic pin order:** Pinned projects render in the exact order they were pinned.
3. **Ghost-free:** Stale keys in `localStorage` (e.g., from another account or a deleted project) are absent from `byKey` and never render.
4. **Search parity:** Both computeds derive from `visibleWorkspaceGroups`, so `searchQuery` filtering and auto-expand apply identically.

### 5.4 `upsertLocalConversation` Enhancement for Workspace-Bound Chats

Currently `upsertLocalConversation` unconditionally inserts any brand-new conversation into `unassigned.value`, even when `conversation.workspaceKey !== null`. We update it so:
- If `conversation.workspaceKey !== null` and a matching group exists in `workspaces.value`:
  - Prepend the new conversation directly into that group's `conversations` array.
- Otherwise (unassigned or brand-new unseen workspace):
  - Keep existing behavior (prepend to `unassigned.value`, with the existing debounced grouping refresh reconciling new groups).

---

## 6. Frontend API & Selection Coordinator

### 6.1 Frontend API (`src/views/api/aiChatWorkspace.ts`)

```ts
export async function openProjectFolder(
  workspaceKey: string
): Promise<OpenProjectFolderResponse> {
  return windowInvoke(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, { workspaceKey });
}

export async function deleteProject(
  workspaceKey: string,
  expectedConversationIds: readonly string[]
): Promise<DeleteProjectResponse> {
  return windowInvoke(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
    workspaceKey,
    confirm: true,
    expectedConversationIds: [...expectedConversationIds],
  });
}
```

### 6.2 Per-Project New Chat Coordinator

Generate a fresh conversation ID and call strict `setWorkspace` with the selected workspace key, directory, optional label and approval preference. After the atomic write, expand the folder, insert the returned project chat and select it. When search is active, the selected empty draft is included in the filtered group so the user can see it.

---


## 7. UI Components & Interaction Architecture

### 7.1 `AiChatWorkspaceFolderGroup.vue`

Extracted component rendering one project folder (`WorkspaceGroupSummary`):

**Props:**
```ts
defineProps<{
  group: VisibleWorkspaceGroup;
  pinned: boolean;
  creatingChat?: boolean;
  chatRouteActive: boolean;
}>();
```

**Emits:**
```ts
defineEmits<{
  (e: "toggle-collapse", workspaceKey: string): void;
  (e: "select-conversation", conversationId: string): void;
  (e: "rename-conversation", conversationId: string): void;
  (e: "new-chat", workspaceKey: string): void;
  (e: "open-folder", workspaceKey: string): void;
  (e: "toggle-pin", workspaceKey: string): void;
  (e: "delete-project", workspaceKey: string): void;
}>();
```

**DOM Structure (preserving roving focus & no nested buttons):**
```html
<section
  class="workspace-group"
  :data-testid="`workspace-group-${group.workspaceKey}`"
>
  <div
    class="group-header-row"
    :class="{ 'menu-open': menuOpen }"
  >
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

  <!-- Existing conversation list (identical markup, testids, and row rename menu) -->
  <ul v-if="!group.collapsed" class="conversation-list">
    ...
  </ul>
</section>
```

**CSS Hover & Overlap Prevention:**
```css
.group-header-row {
  position: relative;
}

.group-header-row:hover .group-header,
.group-header-row:focus-within .group-header,
.group-header-row.menu-open .group-header {
  background: rgba(var(--v-theme-on-surface), 0.05);
  padding-right: 58px;
}

.group-header-row:hover .group-attention,
.group-header-row:focus-within .group-attention,
.group-header-row.menu-open .group-attention {
  opacity: 0;
}

.group-actions {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.12s ease;
}

.group-header-row:hover .group-actions,
.group-header-row:focus-within .group-actions,
.group-header-row.menu-open .group-actions {
  opacity: 1;
  pointer-events: auto;
}

.group-action-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  border: none;
  background: transparent;
  color: rgba(var(--v-theme-on-surface), 0.72);
  cursor: pointer;
}

.group-action-button:hover:not(:disabled),
.group-action-button:focus-visible {
  background: rgba(var(--v-theme-on-surface), 0.08);
  color: rgba(var(--v-theme-on-surface), 1);
}

.group-action-button:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
```

### 7.2 `AiChatWorkspaceSidebar.vue` Layout & Tree Navigation

Inside `<nav class="sidebar-tree" role="tree" ...>`:

1. **Pinned section** (rendered ONLY when `pinnedGroups.length > 0`):
   ```html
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
           :aria-expanded="!pinnedCollapsed"
           :aria-label="
             pinnedCollapsed
               ? (t('workspaceChat.sidebar.expandPinned') || 'Expand pinned projects')
               : (t('workspaceChat.sidebar.collapsePinned') || 'Collapse pinned projects')
           "
           data-testid="workspace-pinned-collapse"
           @click="pinnedCollapsed = !pinnedCollapsed"
         >
           <v-icon
             :icon="pinnedCollapsed ? 'mdi-chevron-down' : 'mdi-chevron-up'"
             size="16"
             aria-hidden="true"
           />
         </v-btn>
       </span>
     </div>
     <template v-if="!pinnedCollapsed">
       <AiChatWorkspaceFolderGroup
         v-for="group in pinnedGroups"
         :key="group.workspaceKey"
         :group="group"
         :pinned="true"
         :creating-chat="creatingChatWorkspaceKey === group.workspaceKey"
         :chat-route-active="chatRouteActive"
         @toggle-collapse="workspaceStore.toggleWorkspaceCollapsed($event)"
         @select-conversation="emit('select', $event)"
         @rename-conversation="emit('rename', $event)"
         @new-chat="emit('new-chat-in-project', $event)"
         @open-folder="emit('open-project-folder', $event)"
         @toggle-pin="workspaceStore.toggleWorkspacePinned($event)"
         @delete-project="emit('delete-project', $event)"
       />
     </template>
   </div>
   ```
2. **Project section** (existing `workspace-tree-header` with Refresh + Collapse):
   - When `!treeCollapsed`: renders `AiChatWorkspaceFolderGroup` for each group in `unpinnedGroups` (`:pinned="false"`), followed by the existing **Other chats** (`visibleUnassigned`) section.
3. **Tree keyboard navigation (`onTreeKeydown`)**:
   - Because `tree.querySelectorAll("button[data-nav-row]")` dynamically collects rows in DOM order, pinned groups + their conversations automatically precede unpinned groups + their conversations + Other chats!
   - Enhance `ArrowLeft` on a group header: currently only `ArrowRight` toggles group collapse on `data-nav-row="group"`; let's make `ArrowRight` expand (if collapsed) and `ArrowLeft` collapse (if expanded) so tree keyboard behavior is consistent and predictable without regressing existing tests.

### 7.3 `AiChatProjectDeleteDialog.vue`

Follows `AiChatRenameDialog.vue` conventions:

**Props:**
```ts
defineProps<{
  modelValue: boolean;
  projectName: string;
  conversationCount: number;
  deleting: boolean;
  error: string | null;
}>();
```

**Emits:**
```ts
defineEmits<{
  (e: "update:modelValue", value: boolean): void;
  (e: "confirm"): void;
  (e: "cancel"): void;
}>();
```

**Contents:**
- `v-card` (`data-testid="delete-project-dialog"`)
- Title: `Delete project`
- Body:
  - Confirmation copy mentioning `projectName` and `conversationCount` chat(s) that will be permanently removed from AiFetchly.
  - Highlighted disk-safety reassurance note (`data-testid="delete-project-disk-notice"`): `"Your local files and folders on disk will not be deleted."`
  - Inline error alert (`role="alert"`, `data-testid="delete-project-error"`) when `error` is non-null.
- Actions:
  - Cancel (`data-testid="delete-project-cancel"`, disabled while `deleting`)
  - Delete project (`color="error"`, `variant="flat"`, `:loading="deleting"`, `:disabled="deleting"`, `data-testid="delete-project-confirm"`)

### 7.4 `AuthenticatedWorkspaceLayout.vue` Orchestration

Handles all project-level actions in one place alongside `sidebarRename`:

1. **`onNewChatInProject(workspaceKey: string)`**:
   - Prevents re-entry for the same `workspaceKey` via `creatingChatWorkspaceKey` ref (passed down to sidebar).
   - Looks up group in `chatWorkspace.workspaces`. If `!group?.canonicalRootPath`, shows notice toast and returns.
   - Calls `await ensureChatRoute()` then `await createAndSelectWorkspaceChat({ workspaceKey: group.workspaceKey, rootPath: group.canonicalRootPath, label: group.displayName || null, approvalState: group.approvalState })`.
   - On error, displays localized notice via `showSystemNotice(...)`.
2. **`onOpenProjectFolder(workspaceKey: string)`**:
   - Calls `await openProjectFolder(workspaceKey)`.
   - On error, maps known error codes (`project_folder_unavailable`, `not_found`, `not_directory`, `open_failed`) to localized messages and displays via `showSystemNotice(...)`.
3. **`onRequestDeleteProject(workspaceKey: string)`**:
   - Looks up group in `chatWorkspace.workspaces`. Captures target `{ workspaceKey, displayName, conversationCount }` and opens `AiChatProjectDeleteDialog`.
4. **`onConfirmDeleteProject()`**:
   - Sets `deleteProjectLoading = true`, clears `deleteProjectError`.
   - Sends the confirmed conversation IDs with the workspace key. A membership denial requires a successful refresh and a new confirmation.
   - Removes prefs: `chatWorkspace.removeWorkspacePrefs(target.workspaceKey)`.
   - If `chatWorkspace.selectedConversationId` is in `result.deletedConversationIds`, calls `await selectedStore.loadSelection(null)`.
   - Calls `await chatWorkspace.bootstrap()`.
   - Closes dialog.
   - On error: sets `deleteProjectError` to error message (keeps dialog open so user sees why deletion was blocked, e.g., busy run).

### 7.5 `data-testid` Contract Table

| Element | `data-testid` |
| --- | --- |
| Pinned section container | `workspace-pinned-section` |
| Pinned section header | `workspace-pinned-header` |
| Pinned collapse button | `workspace-pinned-collapse` |
| Project group section | `workspace-group-${workspaceKey}` |
| Hover New chat (`+`) button | `workspace-group-new-chat-${workspaceKey}` |
| Hover More (`...`) button | `workspace-group-menu-${workspaceKey}` |
| Menu: Show in File Explorer | `workspace-group-open-folder-${workspaceKey}` |
| Menu: Pin / Unpin Project | `workspace-group-pin-${workspaceKey}` |
| Menu: Delete project | `workspace-group-delete-${workspaceKey}` |
| Delete dialog card | `delete-project-dialog` |
| Delete dialog disk-safety notice | `delete-project-disk-notice` |
| Delete dialog error alert | `delete-project-error` |
| Delete dialog cancel button | `delete-project-cancel` |
| Delete dialog confirm button | `delete-project-confirm` |

---

## 8. Internationalization Keys

All 6 locale files (`src/views/lang/{en,zh,es,fr,de,ja}.ts`) will receive the following keys under `workspaceChat`:

```ts
workspaceChat: {
  sidebar: {
    // existing keys...
    pinned: "Pinned",
    collapsePinned: "Collapse pinned projects",
    expandPinned: "Expand pinned projects",
    newChatInProject: "New chat in {project}",
    projectActions: "Project actions for {project}",
    showInFileExplorer: "Show in File Explorer",
    pinProject: "Pin Project",
    unpinProject: "Unpin Project",
    deleteProject: "Delete project",
    openFolderNotFound: "Project folder could not be found on disk.",
    openFolderFailed: "Could not open project folder in File Explorer.",
    newChatInProjectFailed: "Could not start a new chat in this project.",
  },
  deleteProjectDialog: {
    title: "Delete project",
    description:
      'Delete "{project}" and its {count} chat(s) from AiFetchly? This cannot be undone.',
    diskSafetyNotice:
      "Your local files and folders on disk will not be deleted.",
    cancel: "Cancel",
    confirm: "Delete project",
    errorBusy:
      "A conversation in this project is currently running. Stop it before deleting the project.",
    errorFailed: "Could not delete this project. Please try again.",
  },
}
```

---

## 9. Security, Privacy & Observability

1. **Path safety:** Renderer only sends `workspaceKey`. Main process resolves `canonicalRootPath` from the local SQLite database and validates `stat.isDirectory()` before launching the OS file manager.
2. **Destructive-action confirmation:** `AI_CHAT_WORKSPACE_DELETE_PROJECT` enforces `confirm: z.literal(true)` at the Zod IPC boundary and requires an explicit user confirmation dialog in the renderer.
3. **Project files are preserved.** The database transaction performs the destructive conversation mutation. The post-commit cleanup removes only registered app-managed copies whose resolved paths cannot overlap the project.
4. **No path leakage in telemetry:** Action counters record bounded labels only (`capability: "workspace"`, `action: "project_open_folder" | "project_delete"`, `outcome: "opened" | "unconfirmed" | "failed" | "deleted" | "denied_busy"`). Raw directory paths and project names are never written to metrics.

---

## 10. Verification & Testing Plan

### 10.1 Automated Tests

1. **Main-process IPC & Module tests (`test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts`):**
   - `openDirectoryInExplorer`: handles existing dir on `win32`, `darwin`, `linux`, and WSL; rejects missing paths (`not_found`), files (`not_directory`), and relative/traversal paths.
   - `AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER`: resolves authoritative `canonicalRootPath` by `workspaceKey`; rejects invalid `workspaceKey`; returns `denied` when folder does not exist on disk.
   - `AI_CHAT_WORKSPACE_DELETE_PROJECT`:
     - Rejects missing `confirm: true` or invalid `workspaceKey`.
     - Deletes all conversations currently belonging to `workspaceKey`, cancels pending title jobs, and leaves conversations belonging to other projects (including conversations that previously switched away from `workspaceKey`) completely untouched.
     - **Disk-safety assertion:** creates a real temporary directory + sentinel file on disk, binds conversations to it, invokes `AI_CHAT_WORKSPACE_DELETE_PROJECT`, and asserts the directory and sentinel file still exist unchanged on disk!
     - **Atomic busy guard:** when 1 of 3 conversations in the project is busy, asserts the handler returns `status: false` and **all 3** conversations remain intact in DB.
2. **Store tests (`chatWorkspace.ts`):**
   - `pinWorkspace` / `unpinWorkspace` / `toggleWorkspacePinned` persist to `localStorage`, preserve order, deduplicate, and handle corrupted `localStorage` gracefully.
   - `pinnedWorkspaceGroups` and `unpinnedWorkspaceGroups` partition groups without duplication and respect `searchQuery`.
   - `removeWorkspacePrefs` clears both pinned and collapsed state.
   - `upsertLocalConversation` with a matching `workspaceKey` places the row directly into that group instead of `unassigned`.
   - `expandWorkspace` removes a key from `collapsedWorkspaceKeys`.
3. **UI Component tests (`test/vitest/main/components/AiChatWorkspaceSidebar.test.ts` & `AiChatProjectDeleteDialog.test.ts`):**
   - Hover/focus action buttons (`+` and `...`) render on project folders, stay outside `data-nav-row`, and do not trigger folder collapse when clicked.
   - `+` emits `new-chat-in-project` with the folder's `workspaceKey`; disabled when `canonicalRootPath` is `null`.
   - `...` menu renders **Show in File Explorer**, **Pin Project** / **Unpin Project**, and **Delete project** and emits the right events.
   - Clicking **Pin Project** renders `workspace-pinned-section` above `workspace-tree-header`, moves the folder into Pinned (appears once total), toggles menu label to **Unpin Project**, and supports independent Pinned section collapse.
   - Unpinning the last pinned project hides `workspace-pinned-section`.
   - **Other chats** renders no project `+` or `...` buttons.
   - Roving `ArrowUp`/`ArrowDown` navigation traverses Pinned and Project groups seamlessly.
   - `AiChatProjectDeleteDialog`: renders project name, chat count, explicit disk-safety notice, handles Cancel / Confirm / loading / inline error display.

### 10.2 Verification Commands

Run the project-action IPC suite with the main config and the UI tests with the component config.

```sh
npx vitest run --config vite.main.config.mjs test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts
yarn test:components
yarn vue-typecheck
yarn build
yarn build:e2e
xvfb-run -a npx playwright test test/e2e/specs/sidebar-project-actions.test.ts test/e2e/specs/workspace-shell-keyboard.test.ts
```

On hosts with a desktop session, run Playwright directly. The Linux Electron test verifies the exact directory argument passed to a deterministic desktop opener. Native File Explorer, Finder and WSL handoffs still require evidence on those platforms.
