import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";

const openProjectFolderMock = vi.hoisted(() => vi.fn());
const deleteProjectMock = vi.hoisted(() => vi.fn());
const bootstrapWorkspaceMock = vi.hoisted(() => vi.fn());
const setWorkspaceMock = vi.hoisted(() => vi.fn());
const approveWorkspaceMock = vi.hoisted(() => vi.fn());
const loadSelectionMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/api/aiChatWorkspace", () => ({
  openProjectFolder: openProjectFolderMock,
  deleteProject: deleteProjectMock,
  bootstrapWorkspace: bootstrapWorkspaceMock,
  createWorkspaceConversationId: vi.fn(() => "v2-new"),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

vi.mock("@/views/api/workspace", () => ({
  setWorkspace: setWorkspaceMock,
  approveWorkspace: approveWorkspaceMock,
}));

vi.mock("@/views/store/selectedConversation", () => ({
  useSelectedConversationStore: (): { loadSelection: typeof loadSelectionMock } => ({
    loadSelection: loadSelectionMock,
  }),
}));

vi.mock("@/views/store/chatModels", () => ({
  useChatModelsStore: (): { requestRefresh: () => void } => ({
    requestRefresh: (): void => undefined,
  }),
}));

import {
  useProjectFolderActions,
  type ProjectFolderActions,
  type ProjectFolderActionsHost,
} from "@/views/composables/projectFolderActions";
import { IpcRequestError } from "@/views/utils/apirequest";
import type { DeleteProjectResponse } from "@/entityTypes/aiChatWorkspaceTypes";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type { WorkspaceRecord } from "@/entityTypes/workspaceTypes";
import type {
  WorkspaceConversationSummary,
  WorkspaceGroupSummary,
} from "@/entityTypes/aiChatWorkspaceTypes";

type Mock = ReturnType<typeof vi.fn>;

function conversation(
  conversationId: string,
  workspaceKey: string
): WorkspaceConversationSummary {
  return {
    conversationId,
    workspaceKey,
    title: `Chat ${conversationId}`,
    titleRevision: 0,
    preview: "",
    lastActivityAt: "2026-12-09T00:00:00.000Z",
    unread: false,
    attention: "none",
    runtimeStatus: "idle",
    activeRunId: null,
  };
}

function projectGroup(
  workspaceKey: string,
  conversationIds: readonly string[],
  rootPath: string | null = "/tmp/project"
): WorkspaceGroupSummary {
  return {
    workspaceKey,
    displayName: "",
    canonicalRootPath: rootPath,
    approvalState: "approved",
    conversations: conversationIds.map((id) => conversation(id, workspaceKey)),
  };
}

function bindingRecord(overrides: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    id: 7,
    conversationId: "v2-new",
    rootPath: "/tmp/project",
    label: null,
    approvalState: "approved",
    workspaceKey: "ws_a",
    createdAt: "2026-12-09T00:00:00.000Z",
    approvedAt: null,
    revokedAt: null,
    ...overrides,
  };
}

interface Harness {
  readonly actions: ProjectFolderActions;
  readonly store: ReturnType<typeof useChatWorkspaceStore>;
  readonly notices: string[];
  readonly ensureChatRoute: Mock;
}

function setup(): Harness {
  const notices: string[] = [];
  const ensureChatRoute = vi.fn().mockResolvedValue(undefined);
  const host: ProjectFolderActionsHost = {
    ensureChatRoute: (): Promise<void> => ensureChatRoute(),
    showNotice: (text: string): void => {
      notices.push(text);
    },
    // Key-as-text: assertions name the i18n key the layout will translate.
    t: (key: string): string => key,
  };
  const actions = useProjectFolderActions(host);
  return { actions, store: useChatWorkspaceStore(), notices, ensureChatRoute };
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
  openProjectFolderMock.mockReset();
  deleteProjectMock.mockReset();
  bootstrapWorkspaceMock.mockReset();
  bootstrapWorkspaceMock.mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  });
  setWorkspaceMock.mockReset();
  setWorkspaceMock.mockResolvedValue(bindingRecord());
  approveWorkspaceMock.mockReset();
  approveWorkspaceMock.mockResolvedValue(bindingRecord());
  loadSelectionMock.mockReset();
  loadSelectionMock.mockResolvedValue(undefined);
});

describe("useProjectFolderActions — new chat in project (FR-02)", () => {
  it("routes to chat, binds the canonical path, approves, and tracks the in-flight key", async () => {
    const { actions, store, ensureChatRoute } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];

    const pending = actions.onNewChatInProject("ws_a");
    expect(actions.creatingChatWorkspaceKeys.value).toEqual(["ws_a"]);
    await pending;

    expect(ensureChatRoute).toHaveBeenCalledTimes(1);
    // Unnamed folder (displayName "") → NO `label` key: the strict
    // AI_WORKSPACE_SET schema rejects an explicit null (TODO-01). The
    // expected key makes the binding strict (TODO-02).
    expect(setWorkspaceMock.mock.calls[0][0]).toStrictEqual({
      conversationId: "v2-new",
      rootPath: "/tmp/project",
      expectedWorkspaceKey: "ws_a",
      inheritProjectApproval: true,
    });
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
    expect(actions.creatingChatWorkspaceKeys.value).toEqual([]);
    expect(
      store.workspaces.find((g) => g.workspaceKey === "ws_a")?.conversations.map(
        (c) => c.conversationId
      )
    ).toEqual(["v2-new", "v2-a1"]);
  });

  /**
   * TODO-04: the in-flight guard used to be ONE shared key. Starting a slow
   * creation for A and then B overwrote it, so a second click on A started a
   * second request, and whichever request settled first cleared the busy
   * state for the one still pending. Each folder now owns its own entry.
   */
  it("tracks in-flight creations PER folder: concurrent folders never clear each other (TODO-04)", async () => {
    const { actions, store } = setup();
    store.workspaces = [
      projectGroup("ws_a", [], "/tmp/project-a"),
      projectGroup("ws_b", [], "/tmp/project-b"),
    ];
    const releases = new Map<string, (record: WorkspaceRecord) => void>();
    setWorkspaceMock.mockImplementation(
      (payload: { expectedWorkspaceKey: string }): Promise<WorkspaceRecord> =>
        new Promise<WorkspaceRecord>((resolve): void => {
          releases.set(payload.expectedWorkspaceKey, resolve);
        })
    );

    const firstA = actions.onNewChatInProject("ws_a");
    const firstB = actions.onNewChatInProject("ws_b");
    // Repeated clicks are dropped — per folder, not globally.
    await actions.onNewChatInProject("ws_a");
    await actions.onNewChatInProject("ws_b");
    expect(setWorkspaceMock).toHaveBeenCalledTimes(2);
    expect([...actions.creatingChatWorkspaceKeys.value].sort()).toEqual(["ws_a", "ws_b"]);

    releases.get("ws_a")?.(bindingRecord());
    await firstA;
    // Only A settled: B stays busy.
    expect(actions.creatingChatWorkspaceKeys.value).toEqual(["ws_b"]);

    // A is free again while B is still pending.
    const secondA = actions.onNewChatInProject("ws_a");
    await flushPromises();
    expect(setWorkspaceMock).toHaveBeenCalledTimes(3);
    expect([...actions.creatingChatWorkspaceKeys.value].sort()).toEqual(["ws_a", "ws_b"]);

    // B settling must not clear A's newer in-flight request.
    releases.get("ws_b")?.(bindingRecord({ workspaceKey: "ws_b", rootPath: "/tmp/project-b" }));
    await firstB;
    expect(actions.creatingChatWorkspaceKeys.value).toEqual(["ws_a"]);

    releases.get("ws_a")?.(bindingRecord());
    await secondA;
    expect(actions.creatingChatWorkspaceKeys.value).toEqual([]);
  });

  it("clears only the failing folder's entry when one of two concurrent creations fails", async () => {
    const { actions, store, notices } = setup();
    store.workspaces = [
      projectGroup("ws_a", [], "/tmp/project-a"),
      projectGroup("ws_b", [], "/tmp/project-b"),
    ];
    let releaseB: (record: WorkspaceRecord) => void = () => undefined;
    setWorkspaceMock.mockImplementation(
      (payload: { expectedWorkspaceKey: string }): Promise<WorkspaceRecord> => {
        if (payload.expectedWorkspaceKey === "ws_a") {
          return Promise.reject(new Error("project_folder_not_found"));
        }
        return new Promise<WorkspaceRecord>((resolve): void => {
          releaseB = resolve;
        });
      }
    );

    const a = actions.onNewChatInProject("ws_a");
    const b = actions.onNewChatInProject("ws_b");
    await a;
    expect(notices).toEqual(["workspaceChat.sidebar.newChatInProjectUnavailable"]);
    expect(actions.creatingChatWorkspaceKeys.value).toEqual(["ws_b"]);

    releaseB(bindingRecord({ workspaceKey: "ws_b", rootPath: "/tmp/project-b" }));
    await b;
    expect(actions.creatingChatWorkspaceKeys.value).toEqual([]);
  });

  it("ignores a repeated click on the same folder while in flight (FR-02.4)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    let release: (record: WorkspaceRecord) => void = () => undefined;
    setWorkspaceMock.mockImplementation(
      () =>
        new Promise<WorkspaceRecord>((resolve) => {
          release = resolve;
        })
    );

    const first = actions.onNewChatInProject("ws_a");
    await actions.onNewChatInProject("ws_a"); // dropped — same key in flight
    expect(setWorkspaceMock).toHaveBeenCalledTimes(1);

    release(bindingRecord());
    await first;
    expect(actions.creatingChatWorkspaceKeys.value).toEqual([]);
  });

  it("shows the unavailable notice and routes nowhere for a folder without a path", async () => {
    const { actions, store, notices, ensureChatRoute } = setup();
    store.workspaces = [projectGroup("ws_a", [], null)];
    await actions.onNewChatInProject("ws_a");
    expect(ensureChatRoute).not.toHaveBeenCalled();
    expect(notices).toEqual(["workspaceChat.sidebar.newChatInProjectUnavailable"]);
    expect(actions.creatingChatWorkspaceKeys.value).toEqual([]);
  });

  it("shows the failure notice and clears the in-flight key when binding fails (FR-02.3)", async () => {
    const { actions, store, notices } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    setWorkspaceMock.mockResolvedValue(null);
    await actions.onNewChatInProject("ws_a");
    expect(notices).toEqual(["workspaceChat.sidebar.newChatInProjectFailed"]);
    expect(loadSelectionMock).not.toHaveBeenCalled();
    expect(actions.creatingChatWorkspaceKeys.value).toEqual([]);
  });

  /**
   * TODO-02: the main process refuses to bind a chat to a folder that
   * vanished, was replaced by a file, or now resolves to a different
   * project. Each denial must reach the user as a localized notice, with no
   * chat selected and the in-flight state cleared.
   */
  it.each([
    ["project_folder_not_found", "workspaceChat.sidebar.newChatInProjectUnavailable"],
    ["project_folder_not_directory", "workspaceChat.sidebar.newChatInProjectUnavailable"],
    ["project_folder_unavailable", "workspaceChat.sidebar.newChatInProjectUnavailable"],
    ["project_folder_changed", "workspaceChat.sidebar.newChatInProjectFolderChanged"],
    ["Error invoking remote method 'ai-workspace:set': Error: boom", "workspaceChat.sidebar.newChatInProjectFailed"],
    ["project_chat_binding_failed: projection boom", "workspaceChat.sidebar.newChatInProjectFailed"],
  ])("maps a %s denial to %s and selects nothing (TODO-02)", async (message, notice) => {
    const { actions, store, notices, ensureChatRoute } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    setWorkspaceMock.mockRejectedValue(new Error(message));
    await actions.onNewChatInProject("ws_a");
    expect(notices).toEqual([notice]);
    expect(loadSelectionMock).not.toHaveBeenCalled();
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(actions.creatingChatWorkspaceKeys.value).toEqual([]);
    // The folder's existing rows are untouched.
    expect(store.workspaces[0].conversations.map((c) => c.conversationId)).toEqual([
      "v2-a1",
    ]);
    expect(store.unassigned).toEqual([]);
    expect(ensureChatRoute).toHaveBeenCalledTimes(1);
  });
});

describe("useProjectFolderActions — show in file explorer (FR-04.5)", () => {
  it("shows nothing on success", async () => {
    const { actions, notices } = setup();
    openProjectFolderMock.mockResolvedValue({ opened: true, workspaceKey: "ws_a" });
    await actions.onOpenProjectFolder("ws_a");
    expect(openProjectFolderMock).toHaveBeenCalledWith("ws_a");
    expect(notices).toEqual([]);
  });

  it.each([
    ["project_folder_not_found", "workspaceChat.sidebar.openFolderNotFound"],
    ["project_folder_unavailable", "workspaceChat.sidebar.openFolderNotFound"],
    // TODO-08: a replaced folder is not "missing", an unreadable one is neither.
    ["project_folder_not_directory", "workspaceChat.sidebar.openFolderNotDirectory"],
    ["project_folder_inaccessible", "workspaceChat.sidebar.openFolderInaccessible"],
    ["project_folder_invalid_path", "workspaceChat.sidebar.openFolderFailed"],
    ["project_folder_open_failed", "workspaceChat.sidebar.openFolderFailed"],
    [
      "Error invoking remote method 'ai-chat-workspace:open-project-folder': Error: x",
      "workspaceChat.sidebar.openFolderFailed",
    ],
  ])("maps %s to %s", async (message, notice) => {
    const { actions, notices } = setup();
    openProjectFolderMock.mockRejectedValue(new Error(message));
    await actions.onOpenProjectFolder("ws_a");
    expect(notices).toEqual([notice]);
  });
});

describe("useProjectFolderActions — delete project (FR-06)", () => {
  it("captures the target: name derived from the folder path, full chat count", () => {
    const { actions, store } = setup();
    store.workspaces = [
      projectGroup("ws_a", ["v2-a1", "v2-a2"], "/home/me/aiFetchly"),
    ];
    actions.onRequestDeleteProject("ws_a", null);
    expect(actions.deleteTarget.value).toEqual({
      workspaceKey: "ws_a",
      displayName: "aiFetchly",
      conversationCount: 2,
      // TODO-05: the confirmed membership snapshot travels with the request.
      conversationIds: ["v2-a1", "v2-a2"],
    });
    expect(actions.deleteProjectError.value).toBeNull();
  });

  it("ignores an unknown folder key", () => {
    const { actions } = setup();
    actions.onRequestDeleteProject("ws_missing", null);
    expect(actions.deleteTarget.value).toBeNull();
  });

  it("confirm deletes, clears prefs and the active selection, refreshes, closes (FR-06.5)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    store.pinWorkspace("ws_a");
    store.collapseWorkspace("ws_a");
    store.setSelected("v2-a1");
    deleteProjectMock.mockResolvedValue({
      deleted: true,
      workspaceKey: "ws_a",
      deletedConversationIds: ["v2-a1"],
      deletedCount: 1,
      cleanupFailureCount: 0,
      movedConversationIds: [],
      joinedConversationIds: [],
    });
    actions.onRequestDeleteProject("ws_a", null);

    await actions.onConfirmDeleteProject();

    expect(deleteProjectMock).toHaveBeenCalledWith("ws_a", ["v2-a1"]);
    expect(store.pinnedWorkspaceKeys).toEqual([]);
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
    expect(loadSelectionMock).toHaveBeenCalledWith(null);
    expect(bootstrapWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(actions.deleteTarget.value).toBeNull();
    expect(actions.deleteProjectError.value).toBeNull();
    expect(actions.deleteProjectLoading.value).toBe(false);
  });

  it("keeps the selection when the active chat belongs to another project", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    store.setSelected("v2-other");
    deleteProjectMock.mockResolvedValue({
      deleted: true,
      workspaceKey: "ws_a",
      deletedConversationIds: ["v2-a1"],
      deletedCount: 1,
    });
    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();
    expect(loadSelectionMock).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the busy error and untouched prefs on an atomic denial (FR-06.6, AC-10)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    store.pinWorkspace("ws_a");
    deleteProjectMock.mockRejectedValue(
      new Error("project_delete_busy: durable run active")
    );
    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();
    expect(actions.deleteProjectError.value).toBe("busy");
    expect(actions.deleteTarget.value?.workspaceKey).toBe("ws_a");
    expect(store.pinnedWorkspaceKeys).toEqual(["ws_a"]);
    expect(bootstrapWorkspaceMock).not.toHaveBeenCalled();
    expect(actions.deleteProjectLoading.value).toBe(false);
  });

  /**
   * TODO-05: main re-resolves membership at confirmation and refuses when it
   * differs from what the user saw, so the dialog must send that snapshot.
   */
  it("captures the membership at open and confirms with exactly that snapshot (TODO-05)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1", "v2-a2"])];
    actions.onRequestDeleteProject("ws_a", null);
    expect(actions.deleteTarget.value?.conversationIds).toEqual(["v2-a1", "v2-a2"]);
    deleteProjectMock.mockResolvedValue({
      deleted: true,
      workspaceKey: "ws_a",
      deletedConversationIds: ["v2-a1", "v2-a2"],
      deletedCount: 2,
      movedConversationIds: [],
      joinedConversationIds: [],
    });

    await actions.onConfirmDeleteProject();

    expect(deleteProjectMock).toHaveBeenCalledWith("ws_a", ["v2-a1", "v2-a2"]);
    expect(actions.deleteTarget.value).toBeNull();
  });

  it.each([
    ["project_delete_busy: active (durable run active)", "busy"],
    ["project_delete_busy: active (live run)", "busy"],
    ["project_delete_busy: queued (queued execution)", "queued"],
    [
      "project_delete_unverifiable: queue list unavailable: database is locked",
      "unverifiable",
    ],
    ["project_delete_failed: disk I/O error", "failed"],
    ["Error invoking remote method 'x': Error: boom", "failed"],
  ])("classifies %s as %s and deletes nothing (TODO-05)", async (message, code) => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    actions.onRequestDeleteProject("ws_a", null);
    deleteProjectMock.mockRejectedValue(new Error(message));

    await actions.onConfirmDeleteProject();

    expect(actions.deleteProjectError.value).toBe(code);
    expect(actions.deleteTarget.value?.workspaceKey).toBe("ws_a");
    expect(store.pinnedWorkspaceKeys).toEqual([]);
    expect(actions.deleteProjectLoading.value).toBe(false);
  });

  it("a membership change refreshes the sidebar, updates the confirmed set and asks again (TODO-05)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    actions.onRequestDeleteProject("ws_a", null);
    deleteProjectMock.mockRejectedValue(new Error("project_delete_membership_changed: 3"));
    // The authoritative projection now lists three members.
    const refreshed = projectGroup("ws_a", ["v2-a1", "v2-a2", "v2-a3"]);
    bootstrapWorkspaceMock.mockResolvedValue({
      workspaces: [refreshed],
      unassigned: [],
      selectedConversationId: null,
    });

    await actions.onConfirmDeleteProject();

    expect(bootstrapWorkspaceMock).toHaveBeenCalledTimes(1);
    expect(actions.deleteProjectError.value).toBe("changed");
    expect(actions.deleteTarget.value?.conversationCount).toBe(3);
    expect(actions.deleteTarget.value?.conversationIds).toEqual(["v2-a1", "v2-a2", "v2-a3"]);

    // The renewed confirmation carries the refreshed snapshot.
    deleteProjectMock.mockResolvedValue({
      deleted: true,
      workspaceKey: "ws_a",
      deletedConversationIds: ["v2-a1", "v2-a2", "v2-a3"],
      deletedCount: 3,
      movedConversationIds: [],
      joinedConversationIds: [],
    });
    await actions.onConfirmDeleteProject();
    expect(deleteProjectMock).toHaveBeenLastCalledWith("ws_a", ["v2-a1", "v2-a2", "v2-a3"]);
    expect(actions.deleteTarget.value).toBeNull();
  });

  it("closes the dialog when a membership change reveals the project is already gone (TODO-05)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    actions.onRequestDeleteProject("ws_a", null);
    deleteProjectMock.mockRejectedValue(new Error("project_delete_membership_changed: 0"));
    bootstrapWorkspaceMock.mockResolvedValue({
      workspaces: [],
      unassigned: [],
      selectedConversationId: null,
    });

    await actions.onConfirmDeleteProject();

    expect(actions.deleteTarget.value).toBeNull();
    expect(actions.deleteProjectError.value).toBeNull();
  });

  it("surfaces an unconfirmed file-manager handoff", async () => {
    const { actions, notices } = setup();
    openProjectFolderMock.mockResolvedValueOnce({ opened: false, workspaceKey: "ws_a" });
    await actions.onOpenProjectFolder("ws_a");
    expect(notices).toEqual(["workspaceChat.sidebar.openFolderUnconfirmed"]);
  });

  it("keeps refresh failures from reusing a stale confirmation", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    store.pinWorkspace("ws_a");
    store.selectedConversationId = "v2-a1";
    actions.onRequestDeleteProject("ws_a");
    deleteProjectMock.mockRejectedValueOnce(new Error("project_delete_membership_changed: 0"));
    bootstrapWorkspaceMock.mockRejectedValueOnce(new Error("database unavailable"));
    await actions.onConfirmDeleteProject();
    expect(actions.deleteProjectError.value).toBe("unverifiable");
    expect(store.pinnedWorkspaceKeys).toEqual(["ws_a"]);

    bootstrapWorkspaceMock.mockResolvedValue({
      workspaces: [], unassigned: [], selectedConversationId: null,
    });
    await actions.onConfirmDeleteProject();
    expect(deleteProjectMock).toHaveBeenCalledTimes(1);
    expect(loadSelectionMock).toHaveBeenCalledWith(null);
    expect(store.pinnedWorkspaceKeys).toEqual([]);
    expect(actions.deleteTarget.value).toBeNull();
  });

  it("reports any other failure as failed", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    deleteProjectMock.mockRejectedValue(new Error("disk I/O error"));
    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();
    expect(actions.deleteProjectError.value).toBe("failed");
  });

  it("restores focus to the first tree row when the opening activator is gone (FR-06.5)", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    deleteProjectMock.mockResolvedValue({
      deleted: true,
      workspaceKey: "ws_a",
      deletedConversationIds: ["v2-a1"],
      deletedCount: 1,
      cleanupFailureCount: 0,
      movedConversationIds: [],
      joinedConversationIds: [],
    });
    // Stand-in for the deleted folder's (now unmounted) menu button + tree.
    const detachedActivator = document.createElement("button");
    const tree = document.createElement("nav");
    tree.setAttribute("data-testid", "workspace-tree");
    const firstRow = document.createElement("button");
    firstRow.setAttribute("data-nav-row", "group");
    tree.appendChild(firstRow);
    document.body.appendChild(tree);
    try {
      actions.onRequestDeleteProject("ws_a", detachedActivator);
      await actions.onConfirmDeleteProject();
      await flushPromises();
      expect(document.activeElement).toBe(firstRow);
    } finally {
      document.body.removeChild(tree);
    }
  });

  it("keeps focusing the opening activator while it still exists", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    deleteProjectMock.mockResolvedValue({
      deleted: true,
      workspaceKey: "ws_a",
      deletedConversationIds: [],
      deletedCount: 0,
      cleanupFailureCount: 0,
      movedConversationIds: [],
      joinedConversationIds: [],
    });
    const activator = document.createElement("button");
    document.body.appendChild(activator);
    try {
      actions.onRequestDeleteProject("ws_a", activator);
      await actions.onConfirmDeleteProject();
      await flushPromises();
      expect(document.activeElement).toBe(activator);
    } finally {
      document.body.removeChild(activator);
    }
  });

  it("cancel closes without deleting and is ignored while deleting", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", [])];
    actions.onRequestDeleteProject("ws_a", null);
    actions.onCancelDeleteProject();
    expect(actions.deleteTarget.value).toBeNull();
    expect(deleteProjectMock).not.toHaveBeenCalled();

    let release: () => void = () => undefined;
    deleteProjectMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = (): void =>
            resolve({
              deleted: true,
              workspaceKey: "ws_a",
              deletedConversationIds: [],
              deletedCount: 0,
              cleanupFailureCount: 0,
              movedConversationIds: [],
              joinedConversationIds: [],
            });
        })
    );
    actions.onRequestDeleteProject("ws_a", null);
    const inFlight = actions.onConfirmDeleteProject();
    actions.onCancelDeleteProject();
    expect(actions.deleteTarget.value?.workspaceKey).toBe("ws_a");
    release();
    await inFlight;
    expect(actions.deleteTarget.value).toBeNull();
  });
});

function deletedResponse(
  overrides: Partial<DeleteProjectResponse> = {}
): DeleteProjectResponse {
  return {
    deleted: true,
    workspaceKey: "ws_a",
    deletedConversationIds: ["v2-a1", "v2-a2"],
    deletedCount: 2,
    cleanupFailureCount: 0,
    movedConversationIds: [],
    joinedConversationIds: [],
    ...overrides,
  };
}

/**
 * TODO-06: deletion failures and retries must be recoverable. The store used
 * to learn about deleted chats only from the follow-up bootstrap — which
 * captures its own errors and always resolves — so a failed refresh left
 * deleted rows clickable and a deleted transcript selected. Main now reports
 * the exact progress on a partial failure; the renderer reconciles that
 * BEFORE refreshing, keeps the dialog open for the remainder, and surfaces
 * best-effort cleanup failures instead of a silently clean success.
 */
describe("useProjectFolderActions — recoverable deletion (TODO-06)", () => {
  it("drops deleted chats and the emptied folder locally even when the follow-up refresh fails", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1", "v2-a2"])];
    store.pinWorkspace("ws_a");
    store.setSelected("v2-a1");
    bootstrapWorkspaceMock.mockRejectedValue(new Error("ipc down"));
    deleteProjectMock.mockResolvedValue(deletedResponse());

    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();

    expect(loadSelectionMock).toHaveBeenCalledWith(null);
    expect(store.workspaces.map((g) => g.workspaceKey)).toEqual([]);
    expect(store.conversationsById.has("v2-a1")).toBe(false);
    expect(store.conversationsById.has("v2-a2")).toBe(false);
    expect(store.pinnedWorkspaceKeys).toEqual([]);
    expect(actions.deleteTarget.value).toBeNull();
  });

  it("keeps the folder when a chat joined during the deletion", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    deleteProjectMock.mockResolvedValue(
      deletedResponse({
        deletedConversationIds: ["v2-a1"],
        deletedCount: 1,
        joinedConversationIds: ["v2-j9"],
      })
    );
    bootstrapWorkspaceMock.mockResolvedValue({
      workspaces: [projectGroup("ws_a", ["v2-j9"])],
      unassigned: [],
      selectedConversationId: null,
    });

    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();

    expect(store.workspaces.map((g) => g.workspaceKey)).toEqual(["ws_a"]);
    expect(store.conversationsById.has("v2-j9")).toBe(true);
    expect(actions.deleteTarget.value).toBeNull();
  });

  it("reconciles a partial failure locally, narrows the retry to the remainder and says what was deleted", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1", "v2-a2", "v2-a3"])];
    store.setSelected("v2-a1");
    deleteProjectMock.mockRejectedValue(
      new IpcRequestError("project_delete_busy: active (durable run active)", {
        data: {
          workspaceKey: "ws_a",
          deletedConversationIds: ["v2-a1"],
          movedConversationIds: ["v2-a2"],
          failedConversationId: "v2-a3",
        },
      })
    );
    // The follow-up refresh fails too — the arithmetic remainder must stand.
    bootstrapWorkspaceMock.mockRejectedValue(new Error("ipc down"));

    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();

    // Deleted chat gone locally, deleted selection cleared.
    expect(store.conversationsById.has("v2-a1")).toBe(false);
    expect(loadSelectionMock).toHaveBeenCalledWith(null);
    expect(actions.deleteProjectError.value).toBe("busy");
    expect(actions.deletePartialDeletedCount.value).toBe(1);
    // Dialog stays open for exactly what remains: the busy member only.
    expect(actions.deleteTarget.value?.conversationIds).toEqual(["v2-a3"]);
    expect(actions.deleteTarget.value?.conversationCount).toBe(1);

    // The retry confirms with the remainder and then closes.
    deleteProjectMock.mockResolvedValue(
      deletedResponse({ deletedConversationIds: ["v2-a3"], deletedCount: 1 })
    );
    bootstrapWorkspaceMock.mockResolvedValue({
      workspaces: [],
      unassigned: [],
      selectedConversationId: null,
    });
    await actions.onConfirmDeleteProject();
    expect(deleteProjectMock).toHaveBeenLastCalledWith("ws_a", ["v2-a3"]);
    expect(actions.deleteTarget.value).toBeNull();
    expect(actions.deletePartialDeletedCount.value).toBeNull();
  });

  it("ignores malformed progress data on a failure envelope", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    deleteProjectMock.mockRejectedValue(
      new IpcRequestError("project_delete_busy: active (live run)", {
        data: { deletedConversationIds: "v2-a1" },
      })
    );
    actions.onRequestDeleteProject("ws_a", null);
    bootstrapWorkspaceMock.mockResolvedValue({
      workspaces: [projectGroup("ws_a", ["v2-a1"])],
      unassigned: [],
      selectedConversationId: null,
    });
    await actions.onConfirmDeleteProject();
    expect(
      store.workspaces[0].conversations.map((c) => c.conversationId)
    ).toEqual(["v2-a1"]);
    expect(actions.deletePartialDeletedCount.value).toBeNull();
    expect(actions.deleteProjectError.value).toBe("busy");
  });

  it("surfaces best-effort cleanup failures as a notice while the deletion still succeeds", async () => {
    const { actions, store, notices } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    deleteProjectMock.mockResolvedValue(
      deletedResponse({ deletedConversationIds: ["v2-a1"], deletedCount: 1, cleanupFailureCount: 2 })
    );
    actions.onRequestDeleteProject("ws_a", null);
    await actions.onConfirmDeleteProject();
    expect(notices).toEqual(["workspaceChat.sidebar.deleteProjectCleanupWarnings"]);
    expect(actions.deleteTarget.value).toBeNull();
  });
});

describe("useProjectFolderActions — dialog focus restoration (TODO-10)", () => {
  it("a repeated cancel after the dialog closed is a no-op and restores focus exactly once", async () => {
    const { actions, store } = setup();
    store.workspaces = [projectGroup("ws_a", ["v2-a1"])];
    const tree = document.createElement("nav");
    tree.setAttribute("data-testid", "workspace-tree");
    const firstRow = document.createElement("button");
    firstRow.setAttribute("data-nav-row", "group");
    tree.appendChild(firstRow);
    document.body.appendChild(tree);
    const focusSpy = vi.spyOn(firstRow, "focus");
    try {
      actions.onRequestDeleteProject("ws_a", null);
      // The dialog component used to signal cancel twice (cancel + update:modelValue).
      actions.onCancelDeleteProject();
      actions.onCancelDeleteProject();
      await flushPromises();
      expect(actions.deleteTarget.value).toBeNull();
      expect(focusSpy).toHaveBeenCalledTimes(1);
      expect(document.activeElement).toBe(firstRow);
    } finally {
      focusSpy.mockRestore();
      document.body.removeChild(tree);
    }
  });
});
