# Sidebar project folder actions follow-up audit and TODO

Reviewed `bffc8aa6a` on `feat/sidebar-project-folder-actions` against all eight functional requirements, 13 acceptance criteria, the edge cases, and the companion design. The earlier checklist is retained as implementation history. [PRD](./2026-12-09-sidebar-project-folder-actions-prd.md) · [Technical design](./2026-12-09-sidebar-project-folder-actions-technical-design.md) · [Earlier audit](./2026-12-09-sidebar-project-folder-actions-todo.md)

## Resolution

| Item | Implementation |
| --- | --- |
| TODO-01 | Cleanup checks resolved and lexical path overlap before removing app-managed copies. SQLite IPC tests cover equal paths, ancestor and descendant paths, and an alias. |
| TODO-02 | Deletion reserves the confirmed conversations before checking runtime state. Main checks durable queue and run rows again inside the write transaction. Busy denial preserves every conversation. |
| TODO-03 | Confirmation requires the exact membership. A transactional, indexed membership query rejects moves and joins. The write uses a bounded SQL parameter list and has coverage above 5,000 chats. |
| TODO-04 | Database failures roll back every member. Post-commit cleanup reports the committed IDs even on failure. The dialog requires a successful projection refresh before it accepts a renewed confirmation. |
| TODO-05 | Strict `AI_WORKSPACE_SET` commits binding, current inherited approval, and sidebar projection together. Summary notification failure leaves the successful write intact. |
| TODO-06 | Search keeps the selected empty project draft visible and preserves the query. |
| TODO-07 | Focus returns to an enabled section toggle or the search field when the original control is gone. |
| TODO-08 | The opener distinguishes confirmed, failed, and unconfirmed handoffs and handles signal termination. WSL falls back if its host helper rejects, including a late failure. All six locales include the unconfirmed notice. |
| V-01 | The Electron journey covers an app restart on the same profile, creation from Insights, Linux opener arguments, and focus recovery. Native desktop evidence is tracked below. |
| V-02 | The technical design uses the main Vitest configuration, the component test script, and one-shot Vue type checking. |

## Findings at the audited revision

Every functional area had an implementation. The feature failed the deletion safety requirements in specific cases. Isolated SQLite probes reproduced deletion after a chat moved to another project, deletion of local files when artifact cleanup overlapped a project root, and committed deletion reported without its deleted IDs. The existing IPC test for a late busy member explicitly expects partial deletion, which conflicts with AC-10.

## Requirement coverage

| Requirement | Implemented behavior and remaining work |
| --- | --- |
| FR-01 / AC-01, AC-02, AC-11 | Shared folder component renders sibling actions for both sections. Hover, focus, menu-open visibility, click isolation, and Other chats exclusion are covered. |
| FR-02 / AC-03 | Route orchestration, fresh `v2-` IDs, strict binding to the selected workspace key, label handling, approval inheritance, pending-folder approval, expansion, and per-folder duplicate protection are wired. Failure cleanup and immediate visibility during search remain open. [TODO-05](#todo-05) · [TODO-06](#todo-06) |
| FR-03 / AC-04 | Menu items, destructive styling, missing-path disablement, and Pin/Unpin labels are wired. Focus after moving a folder can still be lost. [TODO-07](#todo-07) |
| FR-04 / AC-05 | The preload and strict IPC schema accept a workspace key. Main uses the design's DB path precedence and verifies that the resolved directory exists. Process-result handling, one telemetry outcome, and native handoff evidence remain open. [TODO-08](#todo-08) · [V-01](#v-01) |
| FR-05 / AC-06, AC-07 | The persisted split preserves pin order, ignores unknown keys, and keeps one folder per project. Pinned and Project have independent folds. Search opens both sections and filters conversations. A failed deletion can leave stale preferences, and moving a folder into a folded section loses focus. [TODO-04](#todo-04) · [TODO-07](#todo-07) |
| FR-06 / AC-08, AC-09, AC-10 | The modal presents the count and disk notice with Cancel and explicit confirmation. The normal path removes DB records and clears the initiating selection. An already-busy member found in preflight blocks the whole deletion. Late activity, in-flight membership changes, disk containment, error recovery, and a focus fallback remain open. [TODO-01](#todo-01) · [TODO-02](#todo-02) · [TODO-03](#todo-03) · [TODO-04](#todo-04) · [TODO-07](#todo-07) |
| FR-07 / AC-12 | DOM-order arrow navigation, sibling actions outside the arrow chain, reduced motion, dialog naming, and inline alerts are implemented. The remaining focus cases share one task. [TODO-07](#todo-07) |
| FR-08 / AC-13 | The locale parity test checks 31 keys in all six locales, including interpolation. The renderer config uses English as its fallback. [Locale test](../../../test/vitest/utilitycode/sidebarProjectActionsI18n.test.ts) · [i18n config](../../../src/views/lang/index.ts#L69) |

## Completed implementation work

<a id="todo-01"></a>
### TODO-01 · P0 · Preserve project files when app-managed artifact storage overlaps the project

- [x] **Reproduced with temporary files and SQLite.** The conversation cascade recursively removes a plugin artifact directory. If the bound project is that directory, both the project folder and an unrelated user file in it are deleted, and the IPC returns success. The existing containment test puts the project and artifacts in separate branches of the app-data directory. Design §4.3 allows cleanup of plugin-owned copies under app data and requires the entire project path to survive. [Cascade](../../../src/modules/AIChatV2Module.ts#L724) · [Recursive cleanup](../../../src/service/PluginFileArtifactService.ts#L2129) · [Existing test](../../../test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts#L771)
- **Acceptance.** Preserve every file and directory within the bound project, including when its root equals, contains, or sits below a cleanup target. Check those relationships against resolved paths and cover filesystem aliases. Verify the project's directory, arbitrary local files, `.aifetchly/`, and portable files remain unchanged. Preserve app-managed cleanup outside the project boundary.

<a id="todo-02"></a>
### TODO-02 · P0 · Make busy denial atomic with execution admission

- [x] **Existing SQLite integration test demonstrates the gap.** The handler checks all members before installing the fence and then rechecks each member immediately before deleting it. If a later chat becomes busy, earlier chats have already been deleted. The test asserts that outcome. Ordinary queue submission also checks the fence before asynchronous queue reads and the durable insert, so a submit that already passed the check can cross into the deletion window. The fence currently gates ordinary queue submission alone, while the busy detector also covers scheduled execution, engine turns, and durable run owners. [Preflight and fence](../../../src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts#L259) · [Queue admission](../../../src/service/AIChatTurnQueueService.ts#L604) · [Busy sources](../../../src/main-process/communication/ai-chat-workspace-ipc.ts#L209) · [Integration test](../../../test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts#L484)
- **Acceptance.** Coordinate deletion and execution admission before the authoritative idle check, including admission already in flight and every execution owner that can write to a member. Interleave a submit already past its first guard and a later-member run start with deletion. A busy denial leaves every member's messages, bindings, projections, and artifacts intact. A successful deletion leaves no admitted turn able to recreate a deleted chat.

<a id="todo-03"></a>
### TODO-03 · P0 · Apply deletion to a stable, confirmed membership

- [x] **Reproduced through the registered IPC with SQLite.** Move a chat from A to B while its own final busy lookup is in flight. Its membership was read immediately before that lookup. The next step deletes the conversation and the new B binding, then returns success. The existing moved-chat test changes a later member before its own membership check. The reference-counted fence permits concurrent deletes and workspace writes. [Membership check and delete](../../../src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts#L213) · [Fence](../../../src/service/ConversationDeletionFence.ts#L15) · [Existing test](../../../test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts#L526)
- [x] **Code and existing test.** A new member can join after confirmation. The IPC returns `deleted: true` with `joinedConversationIds`, and the renderer closes the dialog and clears pin/collapse preferences even though the project survives. The strict IPC accepts omitted `expectedConversationIds`, bypassing the newer confirmation check, while the current sidebar sends the full list and fails schema validation at 5,001 members. Main re-reads all non-archived projections and all bindings for each confirmed member. [Joiner test](../../../test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts#L567) · [Renderer success](../../../src/views/composables/projectFolderActions.ts#L371) · [IPC schema](../../../src/schemas/ipc/aiChatWorkspace.ts#L332) · [Membership query](../../../src/modules/AIChatConversationModule.ts#L354)
- **Acceptance.** Coordinate reassignments, new bindings, and competing deletes with the confirmation and mutation boundary. A chat that already moved remains intact in its new project. A changed membership requires renewed confirmation before extra chats can be deleted. A surviving project keeps its preferences and receives a clear outcome. Cover same-size membership swaps, omitted membership or its supported replacement, large projects, and a binding change while the affected member's final busy check is suspended.

<a id="todo-04"></a>
### TODO-04 · P1 · Reconcile deletion results after database and cleanup errors

- [x] **Reproduced with SQLite and an injected read failure.** After a chat is deleted, make the final membership read throw. The outer IPC handler returns a generic denial with no deleted IDs and the projection is already gone. The same progress can be lost when a subsequent loop membership read or title cancellation throws outside the local catch. The renderer then has no reason to remove the deleted row or clear its selected transcript. [Delete loop](../../../src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts#L205) · [Top-level error path](../../../src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts#L330) · [Renderer catch](../../../src/views/composables/projectFolderActions.ts#L400)
- [x] **Code review.** Each conversation deletion mutates multiple stores before deleting its projection. A failure after clearing messages can leave a visible conversation with a partially removed transcript. Best-effort plugin cleanup suppresses per-artifact errors in the service and catches service errors again in the module, so these failures can leave files behind with a zero cleanup warning count. The current warning test mocks a throwing module and skips both production catches. [Per-chat cascade](../../../src/modules/AIChatConversationModule.ts#L846) · [Service catch](../../../src/service/PluginFileArtifactService.ts#L2129) · [Module catch](../../../src/modules/PluginFileArtifactModule.ts#L151) · [Warning test](../../../test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts#L726)
- [x] **Code review.** On a changed-membership denial, `bootstrap()` can fail while leaving the old group loaded. The dialog then treats that old membership as refreshed and offers it again. A successful refresh that finds the project already gone closes without reconciling its stale selection or preferences. [Membership refresh](../../../src/views/composables/projectFolderActions.ts#L302) · [Bootstrap result handling](../../../src/views/store/chatWorkspace.ts#L259)
- **Acceptance.** Use a transactional boundary or durable, explicit progress for committed deletions and any recoverable cleanup. Return proven deleted IDs even if a later read fails. Make retries idempotent and distinguish a failed refresh from a fresh membership. Reconcile sidebar, selected transcript and preferences using verified state. Inject failures during a member's teardown, before the next member, on the final read, and in the actual artifact removal operation.

<a id="todo-05"></a>
### TODO-05 · P1 · Make a failed project-chat creation leave consistent durable state

- [x] **Code review.** Strict SET saves the binding and projection separately. A broadcast exception after projection persistence enters the same catch as a failed write and removes only the binding, so a projection can survive an error toast. If binding rollback itself throws, the rollback failure is logged and a binding can survive. If inherited approval fails and the renderer's compensating delete also fails, it hides the row locally but the next bootstrap restores persisted rows and clears the local discard guard. [Strict binding and publication](../../../src/main-process/communication/ai-workspace-ipc.ts#L42) · [SET rollback](../../../src/main-process/communication/ai-workspace-ipc.ts#L94) · [Approval cleanup](../../../src/views/composables/chatWorkspaceSelection.ts#L70) · [Bootstrap](../../../src/views/store/chatWorkspace.ts#L266)
- **Acceptance.** Keep binding, approval where required, and projection transactionally consistent or durably recoverable. Separate delivery errors from committed DB writes. Inject failures at persistence, notification, approval, and compensating deletion. Check the original selection, persisted records after refresh/restart, and the localized failure notice for each case.

<a id="todo-06"></a>
### TODO-06 · P2 · Keep the newly created project chat visible while searching

- [x] **Reproduced in Electron.** Project actions remain available during sidebar search. Clicking `+` selects and inserts a blank-title, blank-preview row into the correct group. A nonempty search immediately filters that row out, so the center opens a chat with no visible selected row. Clearing the search reveals it. [New row and selection](../../../src/views/composables/chatWorkspaceSelection.ts#L53) · [Search projection](../../../src/views/store/chatWorkspace.ts#L875)
- **Acceptance.** Create an approved or pending chat with an active query, in either section. Make the new selected row immediately visible under its project and define the query behavior explicitly. Verify that only one row is visible for the new chat.

<a id="todo-07"></a>
### TODO-07 · P2 · Restore focus when the intended project control is unavailable

- [x] **Unpin case reproduced in Electron.** Pin/Unpin searches for the moved folder button and header after rendering. A folded destination unmounts both targets and the handler leaves focus outside the sidebar tree in the reproduced case. After deletion with active search, if the original menu and all tree rows disappear, dialog focus falls back to the Project collapse button, which is disabled during search. [Pin focus restoration](../../../src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue#L413) · [Fold button](../../../src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue#L159) · [Delete-dialog focus fallback](../../../src/views/composables/projectFolderActions.ts#L186)
- **Acceptance.** In Electron, pin into folded Pinned, unpin into folded Project, and delete the final visible project while searching. Focus ends on a connected enabled control such as the destination section toggle, search, or an available tree row. Preserve normal return to the menu activator on Cancel and Escape.

<a id="todo-08"></a>
### TODO-08 · P2 · Report directory-opening failures accurately

- [x] **Code review.** The detached opener treats an exit code of `null` as success, including signal termination, and promotes a still-running helper to success after 1.5 seconds. A later unsuccessful handoff produces neither a failure toast nor the WSL Linux fallback. A missing DB path also records `unavailable` where design §9 specifies `failed`. Use a verifiable handoff result or represent an unconfirmed handoff distinctly from an observed success. [Exit handling](../../../src/utils/windowsOpenWith.ts#L34) · [WSL fallback](../../../src/utils/openDirectoryInExplorer.ts#L139) · [Open action telemetry](../../../src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts#L49)
- **Acceptance.** Test early nonzero exit, signal termination, delayed failure, and a legitimate long-running file manager. Verify WSL fallback on a failed Windows handoff and bounded, path-free metric labels. Retain the localized missing, inaccessible and regular-file notices.

## Verification work

<a id="v-01"></a>
### V-01 · Verify the remaining desktop journeys

- [x] The Electron journey restarts the process with the same profile, starts a project chat from Insights, and uses an instrumented `xdg-open` to verify the resolved directory argument. [Electron journeys](../../../test/e2e/specs/sidebar-project-actions.test.ts)
- [ ] Verify a native handoff on Windows File Explorer, macOS Finder, and the WSL Windows host.
- [ ] Verify packaged-app startup. The machine became unresponsive during the local Forge build and the run produced no smoke result.

<a id="v-02"></a>
### V-02 · Correct the design's verification commands

- [x] The bare `npx vitest run ...` command in §10.2 failed to resolve `@/` aliases. The main and component suites need their respective Vite configs. `yarn vue-check` starts watch mode. Use the one-shot `yarn vue-typecheck` for the verification gate. [Design §10.2](./2026-12-09-sidebar-project-folder-actions-technical-design.md#102-verification-commands) · [Package scripts](../../../package.json#L66)

## Implementation verification

- The final feature build passed 138 targeted main-process tests and 73 tests covering the run engine, scheduled runner, and plugin artifacts.
- The six-locale suite passed all 31 checks.
- All five Electron journeys passed under Xvfb, including profile restart, creation from Insights, Linux opener arguments, busy denial, and keyboard focus.
- The renderer build, Electron test build, and Vue type check passed.
- The full component run passed 2,011 of 2,012 tests. Its failing IME case now waits for the slash menu to open, and the focused IME suite passed all three tests. The machine interruption prevented completion of the full rerun.

## Initial audit execution

- `yarn test:components` passed all 2,011 tests in 223 files.
- The targeted main-process run passed 90 of 91 tests on the first run. It covered IPC, workspace membership, the deletion fence, folder openers, and workspace binding. The test that hit the 20-second timeout passed in isolation.
- Locale parity and interpolation passed all 31 checks.
- Three temporary SQLite-backed diagnostic probes reproduced the behavior described in TODO-01, TODO-03, and TODO-04. The probes asserted the observed behavior for this audit.
- The temporary Electron probe reproduced TODO-06 and the folded-destination case in TODO-07. The two existing workspace keyboard journeys and the existing busy-denial journey passed on the first run. The existing approved and pending journeys timed out during Electron startup and both passed on retry.
- `yarn build` and `yarn build:e2e` passed.
- `yarn vue-typecheck` reported the same two unrelated errors recorded in the earlier audit, in `ManagedBrowserSessionCard.vue:468` and `ComputerUseWindowPicker.vue:66`.
