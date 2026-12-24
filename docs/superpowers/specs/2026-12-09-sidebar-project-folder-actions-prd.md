# Sidebar Project Folder Actions & Pinning — Product Requirements

- **Status:** Proposed — awaiting review and approval before implementation.
- **Date:** 2026-12-09 (Asia/Shanghai)
- **Scope:** Workspace sidebar project folder hover actions, per-project new chat, project overflow menu (Show in File Explorer, Pin/Unpin Project, Delete project), and the Pinned section.
- **Companion Technical Design:** [Technical Design](2026-12-09-sidebar-project-folder-actions-technical-design.md)
- **Affected Surface:** Persistent Workspace Sidebar (`AiChatWorkspaceSidebar.vue`), Authenticated Workspace Layout (`AuthenticatedWorkspaceLayout.vue`), Workspace Store (`chatWorkspace.ts`), and Main-Process Workspace IPC (`ai-chat-workspace-ipc.ts`).

---

## 1. Product Decision & Decision Provenance

Users organize AI conversations by local project folder in the left workspace sidebar. Today, project folder headers only support expanding and collapsing. Starting a chat inside a specific project, opening that project's folder in the OS file manager, keeping frequent projects at the top of the list, or cleaning up an old project from AiFetchly all require tedious multi-step workarounds.

This PRD formalizes the requirements agreed in the preceding discussion:

- **Explicitly requested by the user:**
  1. Each project folder row shows a **New chat** button (`+` icon) and a **More** button (`...` icon) on the right side when the user hovers over the folder row.
  2. Clicking **More** (`...`) opens a menu containing:
     - **Show in File Explorer**
     - **Pin Project**
     - **Delete project**
  3. Clicking **Pin Project** creates/shows a **Pinned** section above the **Project** section and displays the pinned project(s) inside it.
  4. **Delete project** removes the project and deletes its conversations inside AiFetchly, and **must NEVER delete, move, or modify any files or folders on disk**.
- **Proposed product defaults (for user review):**
  1. Hover actions also appear on keyboard focus (`:focus-within`) and remain visible while the `...` menu is open so keyboard users and mouse users moving into the dropdown are never blocked.
  2. Clicking **Pin Project** toggles to **Unpin Project** once pinned, and **moves** the project folder from the **Project** list into the **Pinned** section (rather than duplicating it in both sections).
  3. Clicking `+` (New chat) on a project folder creates a new chat pre-bound to that project's folder, automatically inheriting approval if the project folder is already approved.
  4. **Delete project** requires explicit confirmation via a modal dialog that clearly states local files on disk will not be deleted, and blocks deletion atomically if any chat in that project has an active or queued run.
  5. The **Other chats** (unassigned) group is not a project folder and does not show project hover actions.

---

## 2. Problem & Intended Outcome

### Current Pain Points

1. **No quick new chat in a project:** Clicking the global "New chat" button creates an unassigned chat. Users must manually open the workspace picker and re-select a project folder they are already working in.
2. **No way to jump to the folder on disk:** Users cannot open a project's backing directory in File Explorer / Finder directly from the sidebar.
3. **High-priority projects get buried:** Active projects sit in the same flat list as older projects with no way to pin favorites to the top.
4. **No project-level cleanup:** Removing a finished project from the sidebar requires opening and deleting every conversation inside it one by one.

### Intended Experience

```text
Default state (at least one project pinned):
+------------------------------------------+
|  PINNED                             [^]  |
|  > aiFetchly                             |   <-- resting: full title width
|  v marketing-site                   [2]  |   <-- resting: attention badge
|      Campaign copy review                |
|      Landing page audit                  |
|------------------------------------------|
|  PROJECT                        [R] [^]  |
|  > client-demo               [+] [...]   |   <-- hover/focus: reveals + and ...
|  > docs-site                             |
|  > [folder] Other chats                  |
+------------------------------------------+

More (...) menu opened on an unpinned project:
                         +---------------------------+
                         | [folder] Show in File Explorer |
                         | [pin]    Pin Project           |
                         | ------------------------- |
                         | [trash]  Delete project        |  (destructive styling)
                         +---------------------------+

More (...) menu opened on a pinned project:
                         +---------------------------+
                         | [folder] Show in File Explorer |
                         | [pin-off] Unpin Project        |
                         | ------------------------- |
                         | [trash]  Delete project        |  (destructive styling)
                         +---------------------------+
```

When no projects are pinned, the **PINNED** section is completely omitted so the sidebar remains clean and uncluttered.

---

## 3. Current Baseline & Implementation Gaps

| Existing Capability | Gap This Feature Closes |
| --- | --- |
| `AiChatWorkspaceSidebar.vue` renders `WorkspaceGroupSummary` folders with collapse/expand and an attention count badge. | No hover-revealed action buttons (`+` and `...`), no project overflow menu, and no **Pinned** section above **Project**. |
| `chatWorkspace.ts` persists `collapsedWorkspaceKeys` in `localStorage`. | No `pinnedWorkspaceKeys` state, persistence, ordering, or pinned/unpinned group split. |
| `createAndSelectWorkspaceChat()` creates a new unassigned conversation (`workspaceKey: null`). | Cannot create a new chat pre-bound to a specific project folder and placed directly into that folder. |
| `AI_WORKSPACE_SET` and `AI_WORKSPACE_APPROVE` bind and approve a folder for a conversation. | No sidebar trigger to bind + approve on `+` click without racing `useConversationWorkspace`. |
| `AI_CHAT_WORKSPACE_DELETE` deletes a single conversation with busy-run protection (`getConversationBusyReason`). | No atomic project-level deletion IPC or confirmation dialog that deletes all conversations in a project while blocking if any conversation is busy. |
| OS file-opening utilities (`openWindowsFile`, `openMacFile`, `openWindowsFileFromWsl`, `launchDetachedProcess`) exist in main process. | No `workspaceKey`-scoped IPC handler to resolve a project's authoritative `canonicalRootPath` and open it in the OS file manager. |

---

## 4. Goals, Non-Goals, and Anti-Goals

### Goals

- Provide fast, low-clutter per-project actions (`+` New chat and `...` More menu) revealed on hover and keyboard focus.
- Allow users to start a new chat directly inside any project folder in one click.
- Allow users to open any project's local directory in the OS file explorer (Windows File Explorer, macOS Finder, Linux file manager).
- Allow users to pin and unpin projects, displaying pinned projects in a collapsible **Pinned** section above the **Project** section, persisted across restarts.
- Allow users to delete a project from AiFetchly (deleting its AiFetchly chats after explicit confirmation) without ever touching files on disk.
- Preserve existing keyboard navigation (roving focus across tree rows), accessibility standards, and full 6-language internationalization (`en`, `zh`, `es`, `fr`, `de`, `ja`).

### Non-Goals

- Creating, renaming, moving, or deleting directories or files on the user's local filesystem.
- Adding a standalone "empty projects" database table (projects remain projected from conversations bound to a workspace; creating a new chat inside a project persists its conversation projection and workspace binding).
- Drag-and-drop reordering of pinned projects (pinned projects display in deterministic pin order for this release).
- Syncing pinned projects across different machines or cloud accounts (local window/app preference, matching folder collapse state).
- Adding project actions to the **Other chats** (`unassigned`) folder.
- Modifying individual conversation row menus (e.g., conversation rename remains unchanged).

### Anti-Goals (Hard Prohibitions)

- **Disk safety violation:** "Delete project" MUST NEVER delete, trash, rename, or modify any file or folder on the user's local filesystem — including source files, `.aifetchly/` config, or portable workspace memory files on disk.
- **Partial destructive deletion:** If a project has 5 chats and 1 is currently running, "Delete project" MUST NOT delete the other 4 chats and leave the project half-deleted; it must fail cleanly before deleting anything.
- **Untrusted filesystem paths from renderer:** "Show in File Explorer" MUST NOT accept an arbitrary raw path from the renderer process to pass to the OS shell.
- **Duplicate folder rows:** A pinned project MUST NOT appear simultaneously in both **Pinned** and **Project** (which would duplicate conversations and break keyboard focus / test selectors).
- **Broken keyboard navigation:** Adding `+` and `...` buttons MUST NOT insert nested `<button>` elements inside `<button data-nav-row="group">` or pollute the `ArrowUp`/`ArrowDown` roving-focus row chain.

---

## 5. Terminology

| Term | Meaning |
| --- | --- |
| **Project folder** | A `WorkspaceGroupSummary` in the sidebar representing conversations grouped under a single `workspaceKey` (and its `canonicalRootPath`). |
| **Other chats** | The `unassigned` sidebar group holding conversations with `workspaceKey === null`. Not a project folder. |
| **Pinned section** | The collapsible sidebar section titled **Pinned**, shown directly above **Project** whenever at least one visible project folder is pinned. |
| **Delete project** | Removing a project from AiFetchly by permanently deleting all non-archived AiFetchly conversations (and their DB messages/bindings/conversation-scoped artifacts) belonging to that `workspaceKey`, while leaving all local disk files untouched. |
| **Busy conversation** | A conversation that currently has an active coordinator run, scheduled turn, active engine turn, queued/pending execution row, or non-terminal durable run envelope. |

---

## 6. User Stories

| ID | User Story | Observable Outcome |
| --- | --- | --- |
| US-01 | As a user hovering over a project folder, I want quick action icons to appear without cluttering the sidebar at rest. | `+` and `...` appear on the right side of the hovered folder row and disappear when the pointer leaves (unless focused or the menu is open). |
| US-02 | As a user working in a project, I want to click `+` on its folder to start a new chat in that project. | A new chat opens in the center surface, already bound (and approved if the project was approved) to that folder, and appears under that project folder in the sidebar. |
| US-03 | As a user inspecting project files, I want to click `...` -> **Show in File Explorer**. | The OS file manager opens directly to the project's local directory; if the directory no longer exists on disk, a clear toast error is shown. |
| US-04 | As a user with many projects, I want to pin my active projects to the top. | Clicking **Pin Project** moves the folder into a **Pinned** section directly above **Project**; the state persists across app restarts. |
| US-05 | As a user who finished with a pinned project, I want to unpin it. | Clicking **Unpin Project** moves it back to **Project**; if no pinned projects remain, the **Pinned** section disappears. |
| US-06 | As a user cleaning up old work, I want to delete a project from AiFetchly without losing my local code/files. | Clicking **Delete project** shows a confirmation dialog reassuring me that disk files will not be deleted; confirming deletes all AiFetchly chats in that project and removes the folder from the sidebar, while leaving all files on disk untouched. |
| US-07 | As a user with an active AI run inside a project, I want protection against accidentally wiping a running chat. | Attempting to delete a project with a busy conversation is blocked with a clear error message telling me to stop the active run first, and zero chats are deleted. |

---

## 7. Functional Requirements

### FR-01 — Hover & Focus-Revealed Folder Action Buttons

1. Every project folder row (in both the **Pinned** and **Project** sections) renders two action buttons on its right side:
   - **New chat button**: `+` icon (`mdi-plus`), accessible label `"New chat in {project}"` / `"New chat in project"`, tooltip matching label.
   - **More button**: `...` icon (`mdi-dots-horizontal`), accessible label `"Project actions"` / `"More actions for {project}"`.
2. **Visibility states:**
   - **At rest:** Action buttons are visually hidden (`opacity: 0`, non-interactive to stray clicks via `pointer-events: none`) so the project name and attention badge have full width.
   - **Hover / Focus / Menu Open:** Moving the pointer onto the project folder row (`:hover`), focusing any control inside the row (`:focus-within`), or having the row's `...` menu open (`.menu-open`) reveals both buttons (`opacity: 1`, `pointer-events: auto`).
   - **No overlap with attention badge or text:** When action buttons are visible, the attention count badge yields space (or hides while hovered) and the folder title truncates cleanly with ellipsis so icons never paint on top of text or badges.
3. **Event isolation:** Clicking `+` or `...` MUST NOT toggle the project folder's collapse/expand state.
4. **Exclusion:** The **Other chats** (`unassigned`) row does NOT render `+` or `...` project action buttons.

### FR-02 — Per-Project New Chat (`+`)

1. Clicking `+` on a project folder:
   - Navigates to the chat workspace route (`AI_Chat_Workspace`) if the user is currently on an inner route (e.g., Insights, Plugins, Knowledge Library).
   - Generates a fresh `v2-` conversation ID.
   - Binds the conversation to the project's `canonicalRootPath` (preserving the project's `displayName` label if set) via `AI_WORKSPACE_SET`.
   - If the project folder is approved, the strict `AI_WORKSPACE_SET` request inherits the current approval when it commits the workspace binding and chat together. An unapproved folder leaves the binding in `"pending"` state.
   - Inserts the new conversation directly under that project folder in the sidebar, automatically expands that project folder if it was collapsed, and selects the new conversation in the center surface.
2. **Unavailable path:** If a project folder has `canonicalRootPath === null`, the `+` button is disabled (`disabled` attribute + explanatory tooltip).
3. **Failure handling:** If workspace binding fails (e.g., folder deleted on disk or IPC error), the user receives a clear toast notice and no broken/unassigned phantom chat is left selected.
4. **Duplicate-click protection:** While a per-project new chat creation is in flight for a folder, rapid repeat clicks on that folder's `+` button are ignored until it settles.

### FR-03 — Project More Menu (`...`)

1. Clicking `...` opens a contextual dropdown menu (`v-menu` with `role="menu"`) containing:
   - **Show in File Explorer** (`mdi-folder-open-outline`)
   - **Pin Project** (`mdi-pin-outline`) when unpinned, OR **Unpin Project** (`mdi-pin-off-outline`) when pinned
   - Divider
   - **Delete project** (`mdi-delete-outline`, destructive/error color emphasis)
2. Closing the menu (by choosing an item, clicking outside, or pressing `Escape`) clears the `.menu-open` state so hover buttons hide again once the pointer leaves.
3. If `canonicalRootPath === null`, **Show in File Explorer** is disabled.

### FR-04 — Show in File Explorer

1. Clicking **Show in File Explorer** sends `{ workspaceKey }` to the main process (`AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER`).
2. Main process resolves the authoritative `canonicalRootPath` for that `workspaceKey` from the database (never trusting a raw path from the renderer).
3. Main process verifies that the resolved path exists on disk and is a directory (`stat.isDirectory()`).
4. Main process opens the directory in the OS file manager using platform-safe execution:
   - **Windows:** `shell.openPath(dirPath)` (with existing `openWindowsFile` fallback).
   - **macOS:** `shell.openPath(dirPath)` (via `openMacFile`).
   - **WSL:** `wslpath -w` + Windows host opener (`openWindowsFileFromWsl`), falling back to detached `xdg-open`.
   - **Linux:** detached `xdg-open` (never blocking the Electron main process).
5. If the directory no longer exists, is inaccessible, or fails to open, main returns `{ status: false, msg }` and the renderer shows a localized non-blocking toast notice (e.g., `"Project folder could not be found on disk."`).

### FR-05 — Pin / Unpin Project & Pinned Section

1. Clicking **Pin Project** adds the project's `workspaceKey` to the persisted `pinnedWorkspaceKeys` list (preserving pin order, deduplicated).
2. Clicking **Unpin Project** removes `workspaceKey` from `pinnedWorkspaceKeys`.
3. **Pinned section display:**
   - Rendered inside the sidebar tree (`<nav class="sidebar-tree">`) **directly above** the **Project** section header (`workspace-tree-header`).
   - Visible **only when** at least one visible project group is pinned (`pinnedWorkspaceGroups.length > 0`).
   - Has a section header labeled **Pinned** (`data-testid="workspace-pinned-header"`) with a collapse/expand chevron toggle (`data-testid="workspace-pinned-collapse"`, expanded by default).
   - Pinned project folders are **moved** into the **Pinned** section and excluded from the **Project** section below so each project appears exactly once.
   - Collapsing the **Project** section (`workspace-tree-collapse`) only collapses the **Project** section (and **Other chats**); the **Pinned** section has its own independent collapse toggle so pinned projects remain quickly accessible.
4. **Persistence:** `pinnedWorkspaceKeys` persists in `localStorage` (`aiChatWorkspace.pinnedWorkspaces`), surviving page reloads and application restarts. Keys that no longer match any loaded workspace are silently ignored during rendering (no ghost folders).
5. **Search interaction:** When the user types in the sidebar search box, pinned projects filter their conversations identically to unpinned projects and auto-expand to reveal matches.

### FR-06 — Delete Project (AiFetchly-Only, Zero Disk Deletion)

1. Clicking **Delete project** opens a confirmation modal dialog (`AiChatProjectDeleteDialog.vue`) displaying:
   - Dialog title: `"Delete project"`
   - Body explaining that all `{count}` chat(s) in `"{projectName}"` will be permanently deleted from AiFetchly.
   - Explicit reassurance callout: **"Your local files and folders on disk will not be deleted."**
   - **Cancel** button and destructive **Delete project** button.
2. Confirming sends `{ workspaceKey, confirm: true, expectedConversationIds }` to `AI_CHAT_WORKSPACE_DELETE_PROJECT`. A changed membership requires another confirmation.
3. **Main-process atomic busy guard:**
   - Main resolves every non-archived conversation currently belonging to `workspaceKey` (using the exact same newest-binding + projection rule as `getWorkspaceSidebar`).
   - Main checks `getConversationBusyReason(conversationId)` for **every** member conversation before deleting anything.
   - If one or more conversations are busy, main aborts the entire operation without deleting any conversation and returns a structured denial explaining that active/queued runs must be stopped first.
4. **Main-process deletion (DB records only):**
   - For each member conversation: cancels any pending title generation (`getSharedAIChatTitleService().cancelConversation(id)`), then executes `AIChatConversationModule.deleteConversation(id)` (which fences archive/compaction/tool-result scopes, clears messages and conversation-scoped artifacts, removes workspace binding rows, and deletes the conversation projection row).
   - **NEVER touches the local filesystem directory or any files inside the user's project folder.**
5. **Post-delete renderer state:**
   - Removes `workspaceKey` from `pinnedWorkspaceKeys` and `collapsedWorkspaceKeys`.
   - If the currently selected conversation was among the deleted conversation IDs, clears selection (`selectedStore.loadSelection(null)`).
   - Refreshes the sidebar projection via `chatWorkspace.bootstrap()`.
   - Closes the confirmation dialog and restores focus safely.
6. **Error handling:** If deletion fails (e.g., busy-run denial or DB error), the dialog stays open and shows the error message inline so the user can cancel or retry after stopping the run.

### FR-07 — Accessibility & Keyboard Navigation

1. **Roving focus preservation:** Folder headers remain `<button role="treeitem" data-nav-row="group">`. The `+` and `...` buttons are DOM siblings inside a wrapper `.group-header-row` (never nested inside `<button>` and never carrying `data-nav-row`), matching the existing conversation row pattern.
2. **Keyboard discoverability:** Tabbing into a project folder's sibling `+` or `...` buttons triggers `:focus-within` on `.group-header-row`, making the buttons visible with clear focus outlines.
3. **Tree navigation across Pinned & Project:** `ArrowUp` / `ArrowDown` walk seamlessly from pinned project groups/conversations into unpinned project groups/conversations and **Other chats**. `ArrowLeft` on a conversation focuses its nearest preceding group header; `ArrowRight` / `ArrowLeft` on a group header expand/collapse it cleanly.
4. **Reduced motion:** Opacity transitions honor `@media (prefers-reduced-motion: reduce)`.
5. **Dialog accessibility:** `AiChatProjectDeleteDialog.vue` uses Vuetify `v-dialog` (focus trap, Escape to close when not deleting, `role="alert"` for inline errors).

### FR-08 — Internationalization (Mandatory All-Locale Coverage)

All new user-facing labels, tooltips, ARIA labels, menu items, dialog copy, and error notices MUST be added to all 6 supported locale files (`src/views/lang/{en,zh,es,fr,de,ja}.ts`) with safe English fallbacks.

---

## 8. Acceptance Criteria

| ID | Criterion | Verification Method |
| --- | --- | --- |
| AC-01 | Hovering or keyboard-focusing a project folder reveals `+` (New chat) and `...` (More) on the right; leaving hides them unless the menu is open. | Component unit test + visual/CSS verification |
| AC-02 | Clicking `+` or `...` does NOT toggle the folder's collapsed state. | Component unit test |
| AC-03 | Clicking `+` on an approved project creates a new chat bound and approved for that project, expands the folder if collapsed, shows the chat under that folder, and selects it. | Store + layout/component unit test |
| AC-04 | Clicking `...` displays **Show in File Explorer**, **Pin Project** (or **Unpin Project**), and **Delete project**. | Component unit test |
| AC-05 | Clicking **Show in File Explorer** invokes `AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER` with `{ workspaceKey }` (never a raw path), resolves `canonicalRootPath` in main, validates directory existence, and opens the OS file manager; missing directories return a user-safe error shown as a toast. | Main IPC unit test + component test |
| AC-06 | Clicking **Pin Project** shows the **Pinned** section above **Project** containing the pinned project, removes it from **Project** (no duplication), persists across store re-init, and switches the menu item to **Unpin Project**. | Store + component unit test |
| AC-07 | Unpinning the last pinned project hides the **Pinned** section and returns the project to **Project**. | Store + component unit test |
| AC-08 | Clicking **Delete project** opens a confirmation dialog stating chat count and reassuring that local disk files will NOT be deleted; canceling changes nothing. | Component unit test |
| AC-09 | Confirming **Delete project** deletes all conversations in that project from SQLite, removes the folder from the sidebar, unpins/clears its local prefs, clears selection if active, and NEVER deletes or modifies any file on disk. | Main IPC + module integration test (verifying temp dir & files still exist on disk!) |
| AC-10 | Attempting **Delete project** while any conversation in that project is busy aborts atomically with zero conversations deleted and shows an inline error in the dialog. | Main IPC unit test + dialog component test |
| AC-11 | **Other chats** (`unassigned`) does not render project `+` or `...` buttons. | Component unit test |
| AC-12 | Roving `ArrowUp`/`ArrowDown`/`ArrowLeft`/`ArrowRight` keyboard navigation works across Pinned and Project sections without focusing action buttons as tree rows. | Component unit test |
| AC-13 | All 6 language files (`en`, `zh`, `es`, `fr`, `de`, `ja`) contain every new i18n key. | i18n check / test |

---

## 9. Edge Cases & Error Matrix

| Scenario | Expected Behavior |
| --- | --- |
| Project folder deleted externally on disk; user clicks **Show in File Explorer** | Main process `fs.stat` fails → returns `{ status: false, msg: "Project folder not found on disk" }` → renderer displays toast notice. |
| Project folder deleted externally on disk; user clicks **Delete project** | Still succeeds! Project deletion only deletes AiFetchly DB rows for that `workspaceKey` and does not require the disk folder to exist. |
| Project has `canonicalRootPath === null` (legacy/unresolved row) | `+` button and **Show in File Explorer** menu item are disabled; **Pin Project** and **Delete project** still work via `workspaceKey`. |
| User clicks **Delete project** while viewing a chat inside that project | After deletion succeeds, selection clears (`loadSelection(null)`), returning center surface to empty/new-chat state; no stale transcript stays open. |
| User clicks **Delete project** while viewing a chat in a *different* project | Active selection in the other project remains untouched. |
| A conversation used to belong to Project A, then switched to Project B | Deleting Project A deletes ONLY conversations whose current effective `workspaceKey` is Project A; the moved conversation in Project B is untouched. |
| User clicks `+` on a collapsed project folder | Folder automatically expands and the newly created chat is immediately visible and selected inside it. |
| User pins Project A, then deletes Project A | Project A is automatically removed from `pinnedWorkspaceKeys`; if it was the only pinned project, the **Pinned** section disappears. |
| `localStorage` is unavailable or contains corrupted JSON | Pin state degrades gracefully to an empty in-memory list without throwing or breaking sidebar rendering. |
