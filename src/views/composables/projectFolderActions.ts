import { nextTick, ref, type Ref } from "vue";
import { deleteProject, openProjectFolder } from "@/views/api/aiChatWorkspace";
import { IpcRequestError } from "@/views/utils/apirequest";
import { createAndSelectWorkspaceChat } from "@/views/composables/chatWorkspaceSelection";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import { useSelectedConversationStore } from "@/views/store/selectedConversation";
import { workspaceGroupDisplayName } from "@/views/components/aiChatWorkspace/workspaceGroupPresentation";
import type { DeleteProjectErrorCode } from "@/views/components/aiChatWorkspace/projectFolderActionTypes";
import type {
  DeleteProjectFailureProgress,
  WorkspaceGroupSummary,
} from "@/entityTypes/aiChatWorkspaceTypes";

/** Renderer-side translation function (vue-i18n's `t` is assignable). */
export type ProjectFolderActionsTranslate = (
  key: string,
  named?: Record<string, unknown>
) => string;

export interface ProjectFolderActionsHost {
  /** Route to the chat center before creating a project chat (FR-02.1). */
  readonly ensureChatRoute: () => Promise<void>;
  /** Non-blocking toast surface for failures (FR-02.3, FR-04.5). */
  readonly showNotice: (text: string) => void;
  readonly t: ProjectFolderActionsTranslate;
}

/** The project a deletion confirmation was opened for (captured at open time). */
export interface DeleteProjectTarget {
  readonly workspaceKey: string;
  readonly displayName: string;
  readonly conversationCount: number;
  /**
   * TODO-05: the membership the user saw. Sent with the confirmation so main
   * can refuse when it differs from what is about to be destroyed; refreshed
   * in place when the dialog asks for renewed confirmation.
   */
  readonly conversationIds: readonly string[];
}

/** Stable main-process denial prefixes for project deletion (TODO-05). */
const DELETE_BUSY_PREFIX = "project_delete_busy";
const DELETE_UNVERIFIABLE_PREFIX = "project_delete_unverifiable";
const DELETE_CHANGED_PREFIX = "project_delete_membership_changed";

/** Renderer-side code for a failed project deletion, by main-process message. */
export function deleteProjectErrorCode(message: string): DeleteProjectErrorCode {
  if (message.startsWith(DELETE_BUSY_PREFIX)) {
    return message.startsWith(`${DELETE_BUSY_PREFIX}: queued`) ? "queued" : "busy";
  }
  if (message.startsWith(DELETE_UNVERIFIABLE_PREFIX)) return "unverifiable";
  if (message.startsWith(DELETE_CHANGED_PREFIX)) return "changed";
  return "failed";
}

/** The slice of a failure envelope's progress the renderer acts on (TODO-06). */
export type DeleteProjectProgress = Pick<
  DeleteProjectFailureProgress,
  "deletedConversationIds" | "movedConversationIds"
>;

/**
 * TODO-06: progress a `status:false` delete envelope carries next to `msg`
 * (which chats WERE removed before the loop stopped). Untrusted shape —
 * validated structurally before use.
 */
export function deleteFailureProgress(
  err: unknown
): DeleteProjectProgress | null {
  if (!(err instanceof IpcRequestError) || !err.data || typeof err.data !== "object") {
    return null;
  }
  const data = err.data as {
    deletedConversationIds?: unknown;
    movedConversationIds?: unknown;
  };
  if (!Array.isArray(data.deletedConversationIds)) return null;
  if (!data.deletedConversationIds.every((id) => typeof id === "string")) return null;
  const moved = Array.isArray(data.movedConversationIds)
    ? data.movedConversationIds.filter((id): id is string => typeof id === "string")
    : [];
  return {
    deletedConversationIds: data.deletedConversationIds as string[],
    movedConversationIds: moved,
  };
}

export interface ProjectFolderActions {
  /** FR-02.4 / TODO-04: folders whose `+` is in flight, tracked PER folder. */
  readonly creatingChatWorkspaceKeys: Ref<readonly string[]>;
  readonly deleteTarget: Ref<DeleteProjectTarget | null>;
  readonly deleteProjectLoading: Ref<boolean>;
  readonly deleteProjectError: Ref<DeleteProjectErrorCode | null>;
  /**
   * TODO-06: chats a partially failed deletion DID remove (null when none or
   * unknown), so the dialog can say what already happened before the retry.
   */
  readonly deletePartialDeletedCount: Ref<number | null>;
  onNewChatInProject(workspaceKey: string): Promise<void>;
  onOpenProjectFolder(workspaceKey: string): Promise<void>;
  onRequestDeleteProject(
    workspaceKey: string,
    activatorEl?: HTMLElement | null
  ): void;
  onConfirmDeleteProject(): Promise<void>;
  onCancelDeleteProject(): void;
}

/** Stable main-process denial codes that mean "the folder is not on disk". */
const FOLDER_MISSING_CODES: readonly string[] = [
  "project_folder_unavailable",
  "project_folder_not_found",
];

function isMissingFolderError(message: string): boolean {
  return FOLDER_MISSING_CODES.some((code) => message.startsWith(code));
}

/**
 * Codes that mean a project chat cannot be started IN this folder: no usable
 * folder on disk (missing, replaced by a file, unresolvable).
 */
const NEW_CHAT_UNAVAILABLE_CODES: readonly string[] = [
  ...FOLDER_MISSING_CODES,
  "project_folder_not_directory",
  "project_folder_invalid_path",
];

function isNewChatUnavailableError(message: string): boolean {
  return NEW_CHAT_UNAVAILABLE_CODES.some((code) => message.startsWith(code));
}

/** i18n key for a failed "Show in File Explorer", by the main-process code. */
export type OpenFolderFailureNotice =
  | "workspaceChat.sidebar.openFolderNotFound"
  | "workspaceChat.sidebar.openFolderNotDirectory"
  | "workspaceChat.sidebar.openFolderInaccessible"
  | "workspaceChat.sidebar.openFolderFailed";

/**
 * TODO-08: each open failure the main process can prove gets its own
 * localized notice — a replaced folder is not "missing", and an unreadable
 * one is neither.
 */
export function openFolderFailureNotice(message: string): OpenFolderFailureNotice {
  if (message.startsWith("project_folder_not_directory")) {
    return "workspaceChat.sidebar.openFolderNotDirectory";
  }
  if (message.startsWith("project_folder_inaccessible")) {
    return "workspaceChat.sidebar.openFolderInaccessible";
  }
  if (isMissingFolderError(message)) {
    return "workspaceChat.sidebar.openFolderNotFound";
  }
  return "workspaceChat.sidebar.openFolderFailed";
}

/** The clicked folder now resolves to a different canonical project. */
const FOLDER_CHANGED_CODE = "project_folder_changed";

/** i18n key for a failed New chat in a project, by the main-process denial code. */
export type NewChatFailureNotice =
  | "workspaceChat.sidebar.newChatInProjectUnavailable"
  | "workspaceChat.sidebar.newChatInProjectFolderChanged"
  | "workspaceChat.sidebar.newChatInProjectFailed";

export function newChatFailureNotice(message: string): NewChatFailureNotice {
  if (isNewChatUnavailableError(message)) {
    return "workspaceChat.sidebar.newChatInProjectUnavailable";
  }
  if (message.startsWith(FOLDER_CHANGED_CODE)) {
    return "workspaceChat.sidebar.newChatInProjectFolderChanged";
  }
  return "workspaceChat.sidebar.newChatInProjectFailed";
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Where focus goes when the dialog closes: the opening activator while it
 * still exists, else the first row of the sidebar tree (the folder that opened
 * the dialog may itself have just been deleted), else the tree's fold control.
 */
function resolveDialogFocusTarget(
  activator: HTMLElement | null
): HTMLElement | null {
  if (activator && activator.isConnected && !activator.hasAttribute("disabled")) {
    return activator;
  }
  return (
    document.querySelector<HTMLElement>(
      '[data-testid="workspace-tree"] button[data-nav-row]'
    ) ??
    document.querySelector<HTMLElement>('[data-testid="workspace-tree-collapse"]:not(:disabled)') ??
    document.querySelector<HTMLElement>('[data-testid="workspace-search"] input:not(:disabled), input[data-testid="workspace-search"]:not(:disabled)') ??
    document.querySelector<HTMLElement>('[data-testid="workspace-tree"]')
  );
}

/**
 * Sidebar project folder actions (project-folder-actions PRD FR-02 / FR-04 /
 * FR-06), owned by the persistent layout exactly like `useConversationRename`.
 * The target of a deletion is captured when the dialog OPENS — never read
 * from reactive state after awaiting the user.
 */
export function useProjectFolderActions(
  host: ProjectFolderActionsHost
): ProjectFolderActions {
  const chatWorkspace = useChatWorkspaceStore();
  const selectedStore = useSelectedConversationStore();

  /**
   * FR-02.4 / TODO-04: folders whose `+` is in flight (the sidebar disables
   * those buttons). Tracked PER folder: a single shared key let a second
   * folder's request re-enable the first folder's button, and whichever
   * request settled first cleared the busy state of the one still pending.
   */
  const creatingChatWorkspaceKeys = ref<readonly string[]>([]);

  const deleteTarget = ref<DeleteProjectTarget | null>(null);
  const deleteProjectLoading = ref(false);
  const deleteProjectError = ref<DeleteProjectErrorCode | null>(null);
  const deletePartialDeletedCount = ref<number | null>(null);
  /** Element to return focus to when the dialog closes (a11y). */
  let deleteNeedsRefresh = false;
  let deleteActivatorEl: HTMLElement | null = null;

  function findGroup(workspaceKey: string): WorkspaceGroupSummary | null {
    return (
      chatWorkspace.workspaces.find((g) => g.workspaceKey === workspaceKey) ??
      null
    );
  }

  async function onNewChatInProject(workspaceKey: string): Promise<void> {
    // Duplicate-click protection: one in-flight creation per folder.
    if (creatingChatWorkspaceKeys.value.includes(workspaceKey)) return;
    const group = findGroup(workspaceKey);
    if (!group?.canonicalRootPath) {
      host.showNotice(host.t("workspaceChat.sidebar.newChatInProjectUnavailable"));
      return;
    }
    creatingChatWorkspaceKeys.value = [
      ...creatingChatWorkspaceKeys.value,
      workspaceKey,
    ];
    try {
      await host.ensureChatRoute();
      await createAndSelectWorkspaceChat({
        workspaceKey: group.workspaceKey,
        rootPath: group.canonicalRootPath,
        label: group.displayName || null,
        approvalState: group.approvalState,
      });
    } catch (err) {
      // FR-02.3: the coordinator selected nothing, so no phantom chat exists.
      // TODO-02: a missing/changed folder gets its own localized notice.
      host.showNotice(host.t(newChatFailureNotice(errorMessage(err))));
    } finally {
      // Only THIS folder's request settled — other in-flight folders stay busy.
      creatingChatWorkspaceKeys.value = creatingChatWorkspaceKeys.value.filter(
        (key) => key !== workspaceKey
      );
    }
  }

  async function onOpenProjectFolder(workspaceKey: string): Promise<void> {
    try {
      const result = await openProjectFolder(workspaceKey);
      if (result?.opened === false) {
        host.showNotice(
          host.t("workspaceChat.sidebar.openFolderUnconfirmed") ||
          "AiFetchly could not confirm that the file manager opened the project folder."
        );
      }
    } catch (err) {
      host.showNotice(host.t(openFolderFailureNotice(errorMessage(err))));
    }
  }

  function requestDeleteTarget(
    workspaceKey: string
  ): DeleteProjectTarget | null {
    const group = findGroup(workspaceKey);
    if (!group) return null;
    return {
      workspaceKey,
      displayName: workspaceGroupDisplayName(
        group,
        host.t("workspaceChat.sidebar.workspace")
      ),
      conversationCount: group.conversations.length,
      conversationIds: group.conversations.map((c) => c.conversationId),
    };
  }

  function onRequestDeleteProject(
    workspaceKey: string,
    activatorEl?: HTMLElement | null
  ): void {
    const target = requestDeleteTarget(workspaceKey);
    if (!target) return;
    deleteNeedsRefresh = false;
    deleteActivatorEl = activatorEl ?? null;
    deleteTarget.value = target;
    deleteProjectError.value = null;
    deletePartialDeletedCount.value = null;
  }

  /**
   * TODO-05: the membership changed since the user confirmed. Re-read the
   * authoritative projection, show the refreshed set and ask again — or close
   * when the project itself is gone.
   */
  async function reconcileChangedMembership(target: DeleteProjectTarget): Promise<void> {
    deleteNeedsRefresh = true;
    if (!(await chatWorkspace.bootstrap())) {
      deleteProjectError.value = "unverifiable";
      return;
    }
    deleteNeedsRefresh = false;
    const removed = target.conversationIds.filter((id) => !chatWorkspace.conversationsById.has(id));
    await reconcileDeletedConversations(removed);
    const refreshed = requestDeleteTarget(target.workspaceKey);
    if (!refreshed) {
      chatWorkspace.removeWorkspacePrefs(target.workspaceKey);
      closeDeleteDialog();
      return;
    }
    deleteTarget.value = refreshed;
    deleteProjectError.value = "changed";
  }

  /**
   * TODO-06: reconcile what main PROVED it deleted BEFORE any refresh.
   * `bootstrap()` captures its own errors and always resolves, so stale rows
   * must not be left clickable when the follow-up refresh fails.
   */
  async function reconcileDeletedConversations(
    deletedIds: readonly string[]
  ): Promise<void> {
    for (const conversationId of deletedIds) {
      chatWorkspace.discardLocalConversation(conversationId);
    }
    // FR-06.5: no stale transcript stays open when the active chat was deleted.
    const selectedId = chatWorkspace.selectedConversationId;
    if (selectedId && deletedIds.includes(selectedId)) {
      await selectedStore.loadSelection(null);
    }
  }

  /**
   * TODO-06: a deletion that stopped part-way. Keep the dialog open for the
   * retry, but with the membership that actually remains, and tell the user
   * what was already removed.
   */
  async function reconcilePartialDeletion(
    target: DeleteProjectTarget,
    progress: DeleteProjectProgress
  ): Promise<void> {
    await reconcileDeletedConversations(progress.deletedConversationIds);
    deletePartialDeletedCount.value = progress.deletedConversationIds.length;
    const removed = new Set([
      ...progress.deletedConversationIds,
      ...progress.movedConversationIds,
    ]);
    const remaining = target.conversationIds.filter((id) => !removed.has(id));
    // Best-effort authoritative refresh (bootstrap swallows its own errors).
    // The retry snapshot is the arithmetic REMAINDER: rows that moved away
    // may still be rendered locally until a refresh lands, and they are no
    // longer members — confirming them would only trip the membership check.
    await chatWorkspace.bootstrap();
    if (remaining.length === 0) {
      // Every member was deleted or moved: there is nothing left to retry.
      closeDeleteDialog();
      return;
    }
    deleteTarget.value = {
      ...target,
      conversationIds: remaining,
      conversationCount: remaining.length,
    };
  }

  async function onConfirmDeleteProject(): Promise<void> {
    const target = deleteTarget.value;
    if (!target || deleteProjectLoading.value) return;
    deleteProjectLoading.value = true;
    deleteProjectError.value = null;
    deletePartialDeletedCount.value = null;
    try {
      if (deleteNeedsRefresh) {
        await reconcileChangedMembership(target);
        return;
      }
      const result = await deleteProject(
        target.workspaceKey,
        target.conversationIds
      );
      await reconcileDeletedConversations(result.deletedConversationIds);
      // Nothing is left of the folder (no joiner, no member still to move):
      // drop it now rather than rendering an empty folder until the refresh.
      if (result.joinedConversationIds.length === 0) {
        chatWorkspace.removeWorkspaceLocally(target.workspaceKey);
      }
      await chatWorkspace.bootstrap();
      // TODO-06: best-effort cleanup failures never fail the deletion, but
      // they are reported instead of hidden behind a clean success.
      if (result.cleanupFailureCount > 0) {
        host.showNotice(
          host.t("workspaceChat.sidebar.deleteProjectCleanupWarnings", {
            count: result.cleanupFailureCount,
          })
        );
      }
      closeDeleteDialog();
    } catch (err) {
      // FR-06.6: the dialog stays open so the user can stop the run and retry.
      const message = errorMessage(err);
      const code = deleteProjectErrorCode(message);
      const progress = deleteFailureProgress(err);
      if (progress) {
        await reconcilePartialDeletion(target, progress);
      }
      if (code === "changed") {
        await reconcileChangedMembership(target);
      } else {
        deleteProjectError.value = code;
      }
    } finally {
      deleteProjectLoading.value = false;
    }
  }

  function onCancelDeleteProject(): void {
    // A closed dialog has nothing to cancel — a second signal must never
    // schedule another (fallback) focus restoration (TODO-10).
    if (deleteProjectLoading.value || deleteTarget.value === null) return;
    closeDeleteDialog();
  }

  function closeDeleteDialog(): void {
    deleteTarget.value = null;
    deleteNeedsRefresh = false;
    deleteProjectError.value = null;
    deletePartialDeletedCount.value = null;
    const activator = deleteActivatorEl;
    deleteActivatorEl = null;
    // Focus returns AFTER Vuetify's focus trap is released (two ticks — the
    // same rule as the rename dialog, F14).
    void nextTick(() => {
      void nextTick(() => {
        resolveDialogFocusTarget(activator)?.focus?.();
      });
    });
  }

  return {
    creatingChatWorkspaceKeys,
    deleteTarget,
    deleteProjectLoading,
    deleteProjectError,
    deletePartialDeletedCount,
    onNewChatInProject,
    onOpenProjectFolder,
    onRequestDeleteProject,
    onConfirmDeleteProject,
    onCancelDeleteProject,
  };
}
