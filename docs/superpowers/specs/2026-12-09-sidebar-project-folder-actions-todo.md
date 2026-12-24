# Sidebar project folder actions implementation audit and TODO

Reviewed `feat/sidebar-project-folder-actions` at `ae14c87f8` on 2026-12-20 against the [PRD](./2026-12-09-sidebar-project-folder-actions-prd.md) and [technical design](./2026-12-09-sidebar-project-folder-actions-technical-design.md). The audit treats the defaults in the PRD's functional requirements and acceptance criteria as in scope.

**Verdict (2026-12-20 audit).** Every functional area has an implementation, but several acceptance criteria remain incomplete. The highest-priority issues are the rejected New chat action for unnamed projects and project deletion that can race with new work or leave a partially deleted project after an error.

**Status (2026-12-23): every item below is resolved** — twelve fix/test commits (`f35e3e090` … `900726cb4`), each following a red → green test cycle; the per-item "Resolution" notes name the commit and the tests that pin it. Final gate evidence is in [Verification](#verification).

The [follow-up audit](./2026-12-09-sidebar-project-folder-actions-follow-up-todo.md) records remaining requirements and defects found at `bffc8aa6a`.

| Item | Commit | Pinning tests |
| --- | --- | --- |
| TODO-01 | `f35e3e090` | `ipc/ai-workspace-ipc.test.ts` (label contract), `components/workspaceApi.setWorkspacePayload.test.ts`, `chatWorkspaceSelection.projectChat.test.ts`, `AuthenticatedWorkspaceLayout.projectActions.test.ts` |
| TODO-02 | `58ab4f30c` | `WorkspaceModule.bindKey.test.ts` (strict binding), `ipc/ai-workspace-ipc.test.ts` (rollback), coordinator + composable notice tests |
| TODO-03 | `41e189127` | `store/chatWorkspaceProjectChatPlacement.test.ts`, coordinator cleanup tests, `WorkspaceRequiredCard.pendingApproval.test.ts` |
| TODO-04 | `148895faa` | `projectFolderActions.test.ts` (per-folder interleaving), `AiChatWorkspaceSidebar.projectActions.test.ts` |
| TODO-05 | `283ae2ffb` | `aiChatWorkspaceProjectActionsIpc.test.ts` (membership, interleavings, fence), `conversationDeletionFence.test.ts`, dialog notice tests |
| TODO-06 | `f603d479e` | IPC progress + disk-containment tests, composable reconciliation tests, dialog partial note |
| TODO-07 | `28f187b04` | `aiChatWorkspaceProjectMembership.test.ts` (§4.1 tiers), `AiChatWorkspaceFolderGroup.test.ts` |
| TODO-08 | `117f7582c` | `openDirectoryInExplorer.test.ts`, `windowsOpenWith.test.ts`, `wslPath.test.ts`, IPC telemetry, composable notice mapping |
| TODO-09 | `dc4a7c71b` | `AiChatWorkspaceSidebar.projectActions.test.ts` (search across folds) |
| TODO-10 | `fb772eb41` | sidebar focus tests, `AiChatProjectDeleteDialog.test.ts` (single cancel, aria), composable repeated-cancel test |
| TODO-11 | `900726cb4` | `test/e2e/specs/sidebar-project-actions.test.ts` (3 journeys, green under xvfb with the 2 keyboard specs) |
| TODO-12 | `c6278882f` | `AiChatProjectDeleteDialog.test.ts` (placeholder-like names, missing-key fallback) |

## Requirements coverage

| Requirement | Status and evidence |
| --- | --- |
| FR-01 / AC-01, AC-02, AC-11 | Both folder sections share sibling action buttons with hover, focus and menu-open CSS. Other chats has no project actions. Component tests cover markup and click isolation. Electron interaction and visual coverage remain in [TODO-11](#todo-11). |
| FR-02 / AC-03 | Routing, `v2-` IDs, bind-before-select, approval inheritance and folder expansion are wired. The real IPC contract, binding validation, immediate placement and overlapping clicks have gaps. [TODO-01](#todo-01), [TODO-02](#todo-02), [TODO-03](#todo-03), [TODO-04](#todo-04) |
| FR-03 / AC-04 | Menu actions, pin label switching, missing-path disablement and destructive styling are present. Keyboard and focus handling need work. [TODO-10](#todo-10) |
| FR-04 / AC-05 | Strict key-only IPC, database lookup, directory validation, platform dispatch and localized notices are in place. Path precedence and opener failures remain incomplete. [TODO-07](#todo-07), [TODO-08](#todo-08) |
| FR-05 / AC-06, AC-07 | Pin order, deduplication, restart persistence, stale-key handling, independent collapse and moving rows without duplication are covered by tests. Searching a collapsed section can still hide matches. [TODO-09](#todo-09) |
| FR-06 / AC-08, AC-09, AC-10 | Confirmation, cancel, a real SQLite success test with a disk sentinel, exclusion of previously moved chats, and denial for a pre-existing active run are covered. Concurrency, failure recovery, and dialog focus still have gaps. [TODO-05](#todo-05), [TODO-06](#todo-06), [TODO-10](#todo-10) |
| FR-07 / AC-12 | Arrow navigation across folder and conversation rows, sibling actions, reduced-motion CSS and a Vuetify dialog are implemented. Focus can leave the intended control in several keyboard paths. [TODO-10](#todo-10), [TODO-11](#todo-11) |
| FR-08 / AC-13 | All six locale files contain the feature keys, and the locale suite passed. English is the configured fallback. The dialog can alter certain project names after interpolation. [TODO-12](#todo-12) |

## Open work

<a id="todo-01"></a>

### TODO-01 · P1 · Make New chat work for unnamed projects

**Resolution.** The renderer API (`src/views/api/workspace.ts`) is the single place the SET payload is shaped and drops nullish/empty labels; the coordinator omits the label, the layout's provided `createChat(target?)` forwards the target, and the SET schema moved to the pure `src/schemas/ipc/workspace.ts` so renderer tests validate against the production contract.

- [x] Align the renderer's optional label with the actual `AI_WORKSPACE_SET` contract. The layout passes `null` when `displayName` is empty, the coordinator sends it explicitly, and the main-process Zod schema accepts only a string or an omitted field. Clicking `+` on an unnamed folder therefore shows the generic creation error before any binding is attempted. A focused probe against the registered handler confirmed the rejection. The layout happy-path test supplies a named project and mocks the workspace API. [Action handler](../../../src/views/composables/projectFolderActions.ts#L109), [binding request](../../../src/views/composables/chatWorkspaceSelection.ts#L76), [IPC schema](../../../src/main-process/communication/ai-workspace-ipc.ts#L20), [layout test](../../../test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts#L209)
- [x] Forward the optional project target through the provided `ChatWorkspaceSelectionApi.createChat(target?)`. The interface and coordinator accept a target, but the layout provider's zero-argument `createChat` silently discards it. The sidebar `+` bypasses the provider. [Selection interface](../../../src/views/composables/chatWorkspaceSelection.ts#L19), [layout provider](../../../src/views/layout/AuthenticatedWorkspaceLayout.vue#L193)
- **Acceptance.** Create chats from unnamed and explicitly named projects through the production IPC contract. Preserve explicit labels and retain the normal folder-name fallback when a label is absent. Exercise both the sidebar and the provided selection API.

<a id="todo-02"></a>

### TODO-02 · P1 · Reject a missing or changed project folder before completing chat creation

**Resolution.** `AI_WORKSPACE_SET` accepts `expectedWorkspaceKey`: `WorkspaceModule.setWorkspace` strict mode requires an existing directory (stat, not realpath) and a matching resolved key, writes nothing otherwise, and a failed projection write rolls the binding back. The coordinator verifies the returned record and discards a mismatch; the notice distinguishes missing, replaced and changed folders.

- [x] Require an existing directory and a resolved key matching the selected project before approval or selection. `WorkspaceModule.setWorkspace` catches failed path resolution and still saves a binding with a null key. The coordinator accepts that record, substitutes the original project key locally and can approve the unresolved binding. If the directory vanished after sidebar bootstrap, a chat can appear under the project locally and later fall into Other chats. A replacement file can also pass `realpath`, and a changed canonical target can return a different key. The same flow silently tolerates projection persistence failure in `AI_WORKSPACE_SET`, so the chat can disappear on the next refresh. [Workspace module](../../../src/modules/WorkspaceModule.ts#L20), [key resolution](../../../src/service/WorkspaceKeyService.ts), [binding coordinator](../../../src/views/composables/chatWorkspaceSelection.ts#L76), [projection write](../../../src/main-process/communication/ai-workspace-ipc.ts#L58)
- **Acceptance.** Remove or replace the folder after bootstrap, change the canonical target, and inject a projection-write failure. Each case must show a localized failure and leave the previous selection, sidebar, binding rows and projection rows consistent. Preserve the existing legacy workspace behavior for callers that depend on unresolved bindings.

<a id="todo-03"></a>

### TODO-03 · P2 · Keep project chats in the right sidebar group throughout creation

**Resolution.** The store places a row whose key names a rendered folder straight into that folder on either ordering, moves an Other-chats row the moment an event names a known folder, and `discardLocalConversation` keeps a late summary from resurrecting a discarded chat. The required card detects the newest pending binding and offers Approve folder next to Pick another folder.

- [x] Reconcile the bind notification with local upsert. `AI_WORKSPACE_SET` broadcasts before the coordinator finishes. If that summary reaches the store first, `applySummaryEvent` puts the new row under Other chats. The coordinator finds an existing row and only updates it in place, so immediate placement in the project depends on a later bootstrap. A focused store probe confirmed this ordering. If approval fails, the compensating delete also leaves any already-rendered row to a later refresh and suppresses cleanup errors. [Binding broadcast](../../../src/main-process/communication/ai-workspace-ipc.ts#L63), [summary placement](../../../src/views/store/chatWorkspace.ts#L342), [local upsert](../../../src/views/store/chatWorkspace.ts#L474), [approval cleanup](../../../src/views/composables/chatWorkspaceSelection.ts#L90)
- **Acceptance.** Deliver the summary before and after the binding response, with approval both succeeding and failing. A successful chat appears once, directly in the target folder before selection. After failure, no temporary chat survives in either the live sidebar or persisted data.
- **Pending approval.** The pending binding stays in SQLite, but the center surface calls `AI_WORKSPACE_GET`, which returns only approved bindings, and renders a null workspace when it gets null. Verify that a user can see and approve the pre-bound folder without picking it again. Keep AI execution gated until approval. [Workspace lookup](../../../src/modules/WorkspaceModule.ts#L60), [center surface refresh](../../../src/views/composables/useConversationWorkspace.ts#L163)

<a id="todo-04"></a>

### TODO-04 · P2 · Track New chat requests independently per folder

**Resolution.** `creatingChatWorkspaceKeys` tracks every in-flight folder immutably; each request clears only its own entry and the sidebar disables `+` on every in-flight folder.

- [x] Replace the shared in-flight key with state that tracks each pending folder. Start a slow request for A, start one for B, then click `+` on A again. B overwrites the only key, which lets A start a second time. Either request's `finally` also clears the busy state for requests that are still pending. The existing test exercises only repeated clicks on one folder. [Current guard](../../../src/views/composables/projectFolderActions.ts#L93), [same-folder test](../../../test/vitest/main/components/projectFolderActions.test.ts#L164)
- **Acceptance.** Start A and B, repeat both clicks and resolve the original requests in both orders. Each folder accepts one creation and stays disabled until its own request settles.

<a id="todo-05"></a>

### TODO-05 · P1 · Make the project deletion membership and busy check authoritative

**Resolution.** The dialog sends the membership it showed; main refuses with `project_delete_membership_changed` on any difference and re-asks. Members are fenced before the preflight (queue admission refuses a new turn), membership and busy state are re-read before each delete, busy state uses an active-status run query, and an incomplete lookup is a retriable `project_delete_unverifiable` denial.

- [x] Coordinate the membership snapshot and removal with run admission and workspace reassignment. The handler snapshots membership and checks each conversation asynchronously, then starts an unguarded delete loop. A checked chat can become active before its turn in the loop. A chat that moves to a different project during the operation can still be deleted using the old snapshot. A new chat joining the target can survive a reported successful project deletion. The dialog also captures its count at open while main resolves membership at confirmation, so the confirmed count can differ from what is destroyed. [Membership query](../../../src/modules/AIChatConversationModule.ts#L353), [delete preflight and loop](../../../src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts#L83), [run admission](../../../src/main-process/communication/ai-chat-workspace-ipc.ts#L549), [dialog target](../../../src/views/composables/projectFolderActions.ts#L149)
- [x] Make busy detection complete. The shared helper checks only the ten newest durable runs, so older active envelopes can be missed. Errors in the engine, queue and durable lookups can also be swallowed and reported as idle. Use an active-status query and treat an unavailable authoritative check as a retriable denial. Present active and queued denials with actionable localized wording. [Busy detector](../../../src/main-process/communication/ai-chat-workspace-ipc.ts#L176), [active-run model query](../../../src/model/AIChatRun.model.ts#L126), [current durable-run test](../../../test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts#L348)
- **Acceptance.** Interleave a run start, pending enqueue, project reassignment and competing delete with a paused preflight. Cover existing scheduled turns, queue/engine checks, an active envelope older than ten terminal rows, and lookup failure. A denied delete leaves all members intact. A successful delete removes exactly the confirmed eligible membership. Require renewed confirmation when the membership presented to the user changes materially.

<a id="todo-06"></a>

### TODO-06 · P1 · Make deletion failures and retries recoverable

**Resolution.** The failure envelope carries the exact progress; `IpcRequestError.data` exposes it; the composable reconciles proven-deleted rows before refreshing, drops an emptied folder, narrows the retry to the remainder, and `clearConversationReporting` counts best-effort cleanup failures (`cleanupFailureCount` + notice). Disk tests cover `.aifetchly/`, portable files and a plugin-owned artifact copy under app data.

- [x] Make the database mutations atomic across the project, or persist progress and reconcile the exact completed work on error. Each conversation has multiple separate deletion steps. If an early chat is deleted and a later chat's fence or DB call throws, the handler returns a generic failure and no deleted IDs. The renderer therefore keeps the former folder and can keep a deleted transcript selected. Retrying against the remaining members can no longer return the originally deleted ID. Cleanup of some conversation-scoped records is also best-effort, so successful responses can hide cleanup failures. [Project delete loop](../../../src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts#L110), [conversation deletion](../../../src/modules/AIChatConversationModule.ts#L839), [clear and cleanup](../../../src/modules/AIChatV2Module.ts#L616), [renderer reconciliation](../../../src/views/composables/projectFolderActions.ts#L167)
- [x] Reconcile the known deleted IDs locally even when a post-delete bootstrap fails. `bootstrap()` captures errors in store state and resolves, so the dialog closes after a successful delete while stale rows can remain clickable until a later refresh. [Bootstrap](../../../src/views/store/chatWorkspace.ts#L252)
- **Acceptance.** Inject a failure on the second member and separately fail the post-commit sidebar refresh. Verify durable rows, selection, the dialog error and the visible folder after failure and retry. Preserve the project directory, `.aifetchly/` and portable workspace files. The existing clear cascade can remove plugin-owned copies under Electron app data, as design §4.3 allows. Extend the disk test to distinguish those copies from workspace files and verify containment if a project folder overlaps app data. [Artifact cleanup](../../../src/service/PluginFileArtifactService.ts#L2129), [sentinel test](../../../test/vitest/main/aiChatWorkspaceProjectActionsIpc.test.ts#L277)

<a id="todo-07"></a>

### TODO-07 · P2 · Align canonical path lookup with the design

**Resolution.** `findCanonicalPathByWorkspaceKey` applies the design's three tiers (newest non-revoked canonical → newest canonical of any state → newest row's raw path); a folder without a canonical path keeps `+`/Open disabled and Pin/Delete available.

- [x] Apply the design's path precedence. The model selects the newest canonical path even if its binding was revoked and an eligible older binding has a canonical path. If all canonical paths are absent, it uses the newest non-revoked raw root, whereas §4.1 specifies the newest row's raw root. The existing test explicitly expects the divergent raw-path fallback. [Path lookup](../../../src/model/Workspace.model.ts#L89), [current test](../../../test/vitest/main/aiChatWorkspaceProjectMembership.test.ts#L149), [design §4.1](./2026-12-09-sidebar-project-folder-actions-technical-design.md#41-model--module-additions)
- **Acceptance.** Cover mixed approval states, same-timestamp rows, all-revoked rows and raw-only legacy rows. Keep `+` and Open disabled when the rendered summary has no canonical path. Pin and Delete must remain available for that group.

<a id="todo-08"></a>

### TODO-08 · P2 · Report real folder-opening failures and finish WSL fallback

**Resolution.** Bounded-exit launches make a helper's nonzero exit a real `open_failed`; the Windows association fallback is verified; WSL translation is async and time-bounded and a failed host hand-off falls back to Linux; stat failures split into `not_found` vs `inaccessible` with their own notices; the handler counts one bounded `failed` outcome, exception paths included.

- [x] Check the opener result beyond process spawn. Native Linux `xdg-open` and the Windows protocol fallback currently resolve on `spawn`. A helper that launches and exits with a failure status can be counted as opened with no toast. WSL falls back to Linux only when path translation fails. If the Windows host opener rejects, it returns an error immediately. WSL translation itself uses a synchronous subprocess with no timeout. [Directory dispatch](../../../src/utils/openDirectoryInExplorer.ts#L107), [detached launch](../../../src/utils/windowsOpenWith.ts#L39), [WSL translation](../../../src/utils/wslPath.ts#L32)
- [x] Distinguish missing, inaccessible and invalid directories in the result and localized notice. All `stat` errors currently become `not_found`, and the renderer maps a regular file or invalid path to the missing-folder toast. Count terminal failures with the bounded observability outcome in design §9. The current handlers count several custom open outcomes and skip counting exception paths. [Stat handling](../../../src/utils/openDirectoryInExplorer.ts#L70), [notice mapping](../../../src/views/composables/projectFolderActions.ts#L48), [IPC counters](../../../src/main-process/communication/ai-chat-workspace-project-actions-ipc.ts#L36)
- **Acceptance.** Cover WSL translation and host opener failures, Linux helper nonzero exit, native Windows fallback failure, missing folders and permission errors. Preserve asynchronous main-process operation and key-only IPC. Verify that telemetry labels contain only bounded values and that the renderer receives a localized failure notice.

<a id="todo-09"></a>

### TODO-09 · P2 · Reveal search matches inside collapsed sidebar sections

**Resolution.** While a query is active both sections render expanded with inert fold controls; the stored fold preferences are never touched, so clearing the query restores them and pin order is unchanged.

- [x] Make the section-level rendering honor search expansion. The store forces individual folders open during a query, but the sidebar unmounts all folders in a collapsed Pinned or Project section. A query can therefore match a pinned chat and reveal nothing. The current search test checks store projection only. [Search projection](../../../src/views/store/chatWorkspace.ts#L768), [Pinned section](../../../src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue#L118), [Project section](../../../src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue#L193)
- **Acceptance.** Search with Pinned and Project independently collapsed. Matching chats are visible, pin order is preserved, and clearing the query restores each user's collapse preference.

<a id="todo-10"></a>

### TODO-10 · P2 · Preserve keyboard focus across menu, pin and dialog transitions

**Resolution.** The tree leaves keys to the control that owns them (`defaultPrevented` respected; only the tree container enters the chain); focus follows a moved folder after pin/unpin; the dialog emits one cancel and the parent owns `modelValue`; the dialog element is named through `aria-labelledby`.

- [x] Limit tree arrow handling to the intended navigation rows and respect keys handled by Vuetify. `onTreeKeydown` sends focus to the first tree row when focus is on a non-row control. Arrow Up or Down from the More button can open the menu and also trigger that fallback as the event bubbles from the activator. Pin and Unpin move the row between separate rendered sections, removing the focused menu/activator without targeting its new location. [Tree handler](../../../src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue#L447), [menu activator](../../../src/views/components/aiChatWorkspace/AiChatWorkspaceFolderGroup.vue#L49), [pin handler](../../../src/views/components/aiChatWorkspace/AiChatWorkspaceSidebar.vue#L131)
- [x] Handle cancellation once and label the dialog itself. The child emits both `cancel` and `update:modelValue(false)`. The layout closes through both listeners. The first schedules focus on the saved More button and the second schedules fallback focus on the first tree row because the activator was cleared. The title's `aria-label` is on the inner card while Vuetify's dialog element owns `role="dialog"`. [Dialog emissions](../../../src/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue#L149), [layout listeners](../../../src/views/layout/AuthenticatedWorkspaceLayout.vue#L54), [focus restoration](../../../src/views/composables/projectFolderActions.ts#L194), [dialog markup](../../../src/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue#L2)
- **Acceptance.** With real Vuetify overlays, cover opening with keys, pinning/unpinning, Escape, Cancel and successful deletion. Confirm focus returns to the original trigger when present, the moved row after pinning, or an available tree control after deletion. Verify an accessible name on the dialog and retain focus trapping during deletion.

<a id="todo-11"></a>

### TODO-11 · P2 · Add the missing Electron acceptance coverage

**Resolution.** `test/e2e/specs/sidebar-project-actions.test.ts` + `test/e2e/support/sidebarProjectSeed.ts`: approved-project journey (hover reveal, `+`, pin/unpin with focus, reload persistence, OS handoff probe, missing folder, Escape/Cancel, confirmed delete with durable assertions), busy-denial journey with retry, and pending-project journey with in-place approval.

- [x] Add a feature-specific Playwright journey under `test/e2e/specs/` as required by the repository's UI test policy for cross-component flows. Existing component tests stub the menu, dialog or renderer APIs. They cannot verify actual hover visibility, Vuetify Escape and outside-click behavior, focus trapping or the renderer-to-main binding contract. Run approved and pending chat creation from an inner route, moving a folder through Pinned, the missing-folder notice, Cancel, busy denial and confirmed deletion using the application entry points. Exercise a real OS file-manager handoff on supported platforms. [Layout test](../../../test/vitest/main/components/AuthenticatedWorkspaceLayout.projectActions.test.ts), [folder tests](../../../test/vitest/main/components/AiChatWorkspaceFolderGroup.test.ts), [verification plan](./2026-12-09-sidebar-project-folder-actions-technical-design.md#10-verification--testing-plan)
- **Acceptance.** Cover AC-01 through AC-12 across the Electron journey and the targeted main-process and component tests. Include fixture data with messages, a binding, a conversation-scoped artifact and real files in the project so AC-09 verifies both actual data removal and unchanged user files.

<a id="todo-12"></a>

### TODO-12 · P3 · Preserve project names in localized confirmation copy

**Resolution.** Interpolation runs only on the untranslated fallback template in a single pass; a project named `Client {count}` keeps its spelling, and the fallbacks engage when a locale lacks a key.

- [x] Remove the second interpolation pass on already translated text. After `t()` inserts the project name and chat count, `.replace("{count}", ...)` can alter the name itself. For example, a folder named `Client {count}` can be shown as `Client 2`. Apply any fallback interpolation to the untranslated template only. [Current dialog interpolation](../../../src/views/components/aiChatWorkspace/AiChatProjectDeleteDialog.vue#L101)
- **Acceptance.** Render names containing placeholder-like text with the exact original spelling and the correct count. Retain the existing all-locale key and interpolation checks.

## Verification

Final gates on the branch tip (2026-12-23, standalone runs — nothing heavy alongside):

- `npx tsc --noEmit`: 0 errors (the E2E build's type pass surfaced six test-file type errors, fixed in `e21864867`).
- `yarn test:components`: 223 files, 2,011 tests, 0 failures.
- `yarn testmain` (full main-process suite incl. the `tsc` gate, 963 files / 10,680 tests, machine load ≈ 11 from other sessions): 24 failures in 14 files, none in a file this work touches. Re-run standalone: 8 of those files pass (contention); the remaining 6 files / 15 tests (EmailReply upgrade + fake-SMTP, LocalAiRuntimeModule lease, AIChatQueryEngine cancel/stream timing) fail the IDENTICAL way on the pre-work baseline `eaef9a417` in a scratch worktree — pre-existing on this machine, not regressions.
- `yarn vue-typecheck`: only the two pre-existing errors noted below (untouched files).
- `yarn build`: exit 0 (renderer node-leak guard silent).
- `xvfb-run -a npx playwright test test/e2e/specs/sidebar-project-actions.test.ts test/e2e/specs/workspace-shell-keyboard.test.ts`: 5 passed — the three new journeys plus both existing keyboard specs, so the tightened tree-keydown fallback holds in the real app.
- Targeted suites during the work: the project-actions IPC suite (real SQLite: membership confirmation, interleaved run start / reassignment / joiner / lookup failure, fence install + release, partial progress, cleanup-failure reporting, disk containment incl. a plugin-owned artifact copy under app data), the strict-bind module suite (real temp dirs), the opener suites, and the six-locale parity test (31 keys).
- `yarn quality:audit`: the `applySummaryEvent` cognitive-complexity pin became stale (the function dropped below the threshold) and was removed; the remaining re-pins are line shifts only.

Known pre-existing, untouched by this work: `yarn vue-typecheck` reports `TS2322` in `ManagedBrowserSessionCard.vue:468` (`Uint8Array<ArrayBufferLike>` vs `BlobPart`) and `ComputerUseWindowPicker.vue:66` (boolean-only handler for an event that can emit `null`); both reproduce on the feature's base `2f63db614`.

Remaining external halves (environment-gated, not code): a real File Explorer / Finder / WSL-host handoff on those platforms — the Linux journey probes the handoff and asserts it is never misreported as a missing folder; packaged-app smoke.
