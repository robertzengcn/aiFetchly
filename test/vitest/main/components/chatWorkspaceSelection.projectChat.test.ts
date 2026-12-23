import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const setWorkspaceMock = vi.hoisted(() => vi.fn());
const loadSelectionMock = vi.hoisted(() => vi.fn());
const deleteConversationMock = vi.hoisted(() => vi.fn());
const requestRefreshMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/api/workspace", () => ({
  setWorkspace: setWorkspaceMock,
}));

vi.mock("@/views/api/aiChatWorkspace", () => ({
  createWorkspaceConversationId: vi.fn(() => "v2-new"),
  deleteConversation: deleteConversationMock,
  bootstrapWorkspace: vi.fn().mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  }),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

vi.mock("@/views/store/selectedConversation", () => ({
  useSelectedConversationStore: (): { loadSelection: typeof loadSelectionMock } => ({
    loadSelection: loadSelectionMock,
  }),
}));

vi.mock("@/views/store/chatModels", () => ({
  useChatModelsStore: (): { requestRefresh: typeof requestRefreshMock } => ({
    requestRefresh: requestRefreshMock,
  }),
}));

import {
  createAndSelectWorkspaceChat,
  type CreateProjectChatTarget,
} from "@/views/composables/chatWorkspaceSelection";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import { workspaceSetSchema } from "@/schemas/ipc/workspace";
import type { WorkspaceRecord } from "@/entityTypes/workspaceTypes";
import type { WorkspaceGroupSummary } from "@/entityTypes/aiChatWorkspaceTypes";

const TARGET: CreateProjectChatTarget = {
  workspaceKey: "ws_a",
  rootPath: "/tmp/project-a",
  label: "Alpha",
  approvalState: "approved",
};

function bindingRecord(overrides: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    id: 7,
    conversationId: "v2-new",
    rootPath: "/tmp/project-a",
    label: "Alpha",
    approvalState: "pending",
    workspaceKey: "ws_a",
    createdAt: "2026-12-09T00:00:00.000Z",
    approvedAt: null,
    revokedAt: null,
    ...overrides,
  };
}

function seedGroup(): WorkspaceGroupSummary {
  const group: WorkspaceGroupSummary = {
    workspaceKey: "ws_a",
    displayName: "Alpha",
    canonicalRootPath: "/tmp/project-a",
    approvalState: "approved",
    conversations: [],
  };
  const store = useChatWorkspaceStore();
  store.workspaces = [group];
  return group;
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
  setWorkspaceMock.mockReset();
  loadSelectionMock.mockReset();
  loadSelectionMock.mockResolvedValue(undefined);
  deleteConversationMock.mockReset();
  deleteConversationMock.mockResolvedValue({ deleted: true });
  requestRefreshMock.mockReset();
  setWorkspaceMock.mockResolvedValue(bindingRecord());

});

describe("createAndSelectWorkspaceChat(target) — FR-02 / AC-03", () => {
  it("binds AND approves an approved project before selecting the new chat", async () => {
    seedGroup();
    const store = useChatWorkspaceStore();
    store.toggleWorkspaceCollapsed("ws_a"); // collapsed folder

    const id = await createAndSelectWorkspaceChat(TARGET);

    expect(id).toBe("v2-new");
    expect(requestRefreshMock).toHaveBeenCalledTimes(1);
    expect(setWorkspaceMock).toHaveBeenCalledWith({
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      label: "Alpha",
      // TODO-02: strict binding — main must refuse a missing/changed folder.
      expectedWorkspaceKey: "ws_a",
      inheritProjectApproval: true,
    });
    // Bind + approve happen BEFORE the selection handshake (no refresh race).
    expect(setWorkspaceMock.mock.invocationCallOrder[0]).toBeLessThan(
      loadSelectionMock.mock.invocationCallOrder[0]
    );
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
    // The folder expanded and the row landed inside it.
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
    expect(
      store.workspaces[0].conversations.map((c) => c.conversationId)
    ).toEqual(["v2-new"]);
    expect(store.unassigned).toEqual([]);
  });

  it("leaves a pending project pending (no approval call)", async () => {
    seedGroup();
    await createAndSelectWorkspaceChat({ ...TARGET, approvalState: "pending" });
    expect(setWorkspaceMock.mock.calls[0][0]).not.toHaveProperty("inheritProjectApproval");
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
  });

  // NOTE (TODO-02): the old "fall back to the target key when the binding row
  // carries none" behavior is gone on purpose — a binding that did not resolve
  // to the clicked project must never be shown under it. See the
  // "refuses a binding …" cases below.

  it("throws on binding failure and selects nothing (no phantom chat)", async () => {
    seedGroup();
    setWorkspaceMock.mockResolvedValue(null);
    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "Failed to bind workspace for new chat"
    );
    expect(loadSelectionMock).not.toHaveBeenCalled();
    const store = useChatWorkspaceStore();
    expect(store.workspaces[0].conversations).toEqual([]);
    expect(store.unassigned).toEqual([]);
  });

  it("does not change selection or search when atomic binding rejects", async () => {
    seedGroup();
    const store = useChatWorkspaceStore();
    store.searchQuery = "existing chat";
    setWorkspaceMock.mockRejectedValue(new Error("project_chat_binding_failed"));
    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow("project_chat_binding_failed");
    expect(store.searchQuery).toBe("existing chat");
    expect(store.workspaces[0].conversations).toEqual([]);
    expect(loadSelectionMock).not.toHaveBeenCalled();
  });

  it.each(["approved", "pending"])("reveals the newly created %s chat during search", async (approvalState) => {
    seedGroup();
    const store = useChatWorkspaceStore();
    store.pinWorkspace("ws_a");
    store.searchQuery = "existing chat";
    loadSelectionMock.mockImplementation(async (id: string): Promise<void> => { store.selectedConversationId = id; });
    await createAndSelectWorkspaceChat({ ...TARGET, approvalState });
    expect(store.searchQuery).toBe("existing chat");
    expect(store.pinnedWorkspaceGroups[0].conversations.map((row) => row.conversationId)).toEqual(["v2-new"]);
  });

  /**
   * TODO-01: an unnamed folder (no explicit label on any binding) used to send
   * `label: null`, which the strict AI_WORKSPACE_SET schema rejects before any
   * binding is attempted. The coordinator must omit the field so the chat is
   * bound and the folder-name fallback still comes from the canonical path.
   */
  it.each([
    ["null", null],
    ["empty", ""],
    ["omitted", undefined],
  ])("binds an unnamed project with NO label field (%s) — payload passes the production schema", async (_name, label) => {
    const store = useChatWorkspaceStore();
    store.workspaces = [{ ...seedGroup(), displayName: "" }];
    setWorkspaceMock.mockResolvedValue(bindingRecord({ label: null }));

    const id = await createAndSelectWorkspaceChat({
      workspaceKey: "ws_a",
      rootPath: "/tmp/project-a",
      approvalState: "approved",
      ...(label === undefined ? {} : { label: label as string | null }),
    });

    expect(id).toBe("v2-new");
    const payload = setWorkspaceMock.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toStrictEqual({
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      expectedWorkspaceKey: "ws_a",
      inheritProjectApproval: true,
    });
    // The REAL main-process schema (not a hand-built shape) accepts it.
    expect(workspaceSetSchema.safeParse(payload).success).toBe(true);
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
    // Row sits inside the folder; the sidebar derives its name from the path.
    expect(store.workspaces[0].conversations.map((c) => c.conversationId)).toEqual([
      "v2-new",
    ]);
    expect(store.unassigned).toEqual([]);
  });

  it("keeps an explicit label and the production schema still accepts the payload", async () => {
    seedGroup();
    await createAndSelectWorkspaceChat(TARGET);
    const payload = setWorkspaceMock.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toStrictEqual({
      conversationId: "v2-new",
      rootPath: "/tmp/project-a",
      label: "Alpha",
      expectedWorkspaceKey: "ws_a",
      inheritProjectApproval: true,
    });
    expect(workspaceSetSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects an invalid expectedWorkspaceKey shape at the production schema", () => {
    expect(
      workspaceSetSchema.safeParse({
        conversationId: "v2-new",
        rootPath: "/tmp/project-a",
        expectedWorkspaceKey: "bad key!",
      }).success
    ).toBe(false);
    expect(
      workspaceSetSchema.safeParse({
        conversationId: "v2-new",
        rootPath: "/tmp/project-a",
        expectedWorkspaceKey: null,
      }).success
    ).toBe(false);
  });

  /**
   * TODO-02: a binding that resolved to a DIFFERENT key than the clicked
   * project (or none) must never be approved or shown under that project —
   * the row is removed again and nothing is selected.
   */
  it("refuses a binding whose resolved key differs from the selected project (TODO-02)", async () => {
    seedGroup();
    setWorkspaceMock.mockResolvedValue(
      bindingRecord({ workspaceKey: "ws_other_folder" })
    );

    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "project_folder_changed"
    );
    expect(deleteConversationMock).not.toHaveBeenCalled();
    expect(loadSelectionMock).not.toHaveBeenCalled();
    const store = useChatWorkspaceStore();
    expect(store.workspaces[0].conversations).toEqual([]);
    expect(store.unassigned).toEqual([]);
  });

  it("refuses a binding that came back without any resolved key (TODO-02)", async () => {
    seedGroup();
    setWorkspaceMock.mockResolvedValue(bindingRecord({ workspaceKey: null }));

    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "project_folder_changed"
    );
    expect(loadSelectionMock).not.toHaveBeenCalled();
  });

  it("propagates the main-process folder denial and selects nothing (TODO-02)", async () => {
    seedGroup();
    setWorkspaceMock.mockRejectedValue(new Error("project_folder_not_found"));

    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "project_folder_not_found"
    );
    expect(deleteConversationMock).not.toHaveBeenCalled();
    expect(loadSelectionMock).not.toHaveBeenCalled();
    const store = useChatWorkspaceStore();
    expect(store.workspaces[0].conversations).toEqual([]);
    expect(store.unassigned).toEqual([]);
  });

  it("without a target keeps the global New chat behaviour (unassigned)", async () => {
    const id = await createAndSelectWorkspaceChat();
    expect(id).toBe("v2-new");
    expect(setWorkspaceMock).not.toHaveBeenCalled();
    const store = useChatWorkspaceStore();
    expect(store.unassigned.map((c) => c.conversationId)).toEqual(["v2-new"]);
    expect(store.unassigned[0].workspaceKey).toBeNull();
    expect(loadSelectionMock).toHaveBeenCalledWith("v2-new");
  });
});
