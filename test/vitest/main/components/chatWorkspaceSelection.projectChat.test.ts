import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

const setWorkspaceMock = vi.hoisted(() => vi.fn());
const approveWorkspaceMock = vi.hoisted(() => vi.fn());
const loadSelectionMock = vi.hoisted(() => vi.fn());
const deleteConversationMock = vi.hoisted(() => vi.fn());
const requestRefreshMock = vi.hoisted(() => vi.fn());

vi.mock("@/views/api/workspace", () => ({
  setWorkspace: setWorkspaceMock,
  approveWorkspace: approveWorkspaceMock,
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
  approveWorkspaceMock.mockReset();
  loadSelectionMock.mockReset();
  loadSelectionMock.mockResolvedValue(undefined);
  deleteConversationMock.mockReset();
  deleteConversationMock.mockResolvedValue({ deleted: true });
  requestRefreshMock.mockReset();
  setWorkspaceMock.mockResolvedValue(bindingRecord());
  approveWorkspaceMock.mockResolvedValue(
    bindingRecord({ approvalState: "approved", approvedAt: "2026-12-09T00:00:01.000Z" })
  );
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
    });
    expect(approveWorkspaceMock).toHaveBeenCalledWith(7);
    // Bind + approve happen BEFORE the selection handshake (no refresh race).
    expect(setWorkspaceMock.mock.invocationCallOrder[0]).toBeLessThan(
      loadSelectionMock.mock.invocationCallOrder[0]
    );
    expect(approveWorkspaceMock.mock.invocationCallOrder[0]).toBeLessThan(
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
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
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
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(loadSelectionMock).not.toHaveBeenCalled();
    const store = useChatWorkspaceStore();
    expect(store.workspaces[0].conversations).toEqual([]);
    expect(store.unassigned).toEqual([]);
  });

  it("throws on approval failure, removes the orphan row, and selects nothing (FR-02.3)", async () => {
    seedGroup();
    approveWorkspaceMock.mockResolvedValue(null);
    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "Failed to approve workspace for new chat"
    );
    // The binding + projection row already existed — they are cleaned up so
    // no empty "phantom" chat lingers in the folder after the next bootstrap.
    expect(deleteConversationMock).toHaveBeenCalledWith("v2-new");
    expect(loadSelectionMock).not.toHaveBeenCalled();
    expect(useChatWorkspaceStore().unassigned).toEqual([]);
  });

  it("cleans up and still throws when the approval IPC itself fails", async () => {
    seedGroup();
    approveWorkspaceMock.mockRejectedValue(new Error("ipc down"));
    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "Failed to approve workspace for new chat"
    );
    expect(deleteConversationMock).toHaveBeenCalledWith("v2-new");
    expect(loadSelectionMock).not.toHaveBeenCalled();
  });

  /**
   * TODO-03: AI_WORKSPACE_SET broadcasts a summary BEFORE this coordinator
   * resumes, so the row the bind created may already be rendered in the
   * folder when approval fails. The compensating delete must clear that live
   * row too — no empty chat may survive in the sidebar or in persisted data.
   */
  it("clears the row the bind broadcast already placed when approval fails (TODO-03)", async () => {
    seedGroup();
    const store = useChatWorkspaceStore();
    // Emulates the broadcast landing first: the store already shows the chat.
    store.upsertLocalConversation({
      conversationId: "v2-new",
      workspaceKey: "ws_a",
      title: "",
      preview: "",
      lastActivityAt: "2026-12-09T00:00:00.000Z",
      unread: false,
      attention: "none",
      runtimeStatus: "idle",
      activeRunId: null,
    });
    approveWorkspaceMock.mockResolvedValue(null);

    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "Failed to approve workspace for new chat"
    );

    expect(deleteConversationMock).toHaveBeenCalledWith("v2-new");
    expect(
      store.workspaces[0].conversations.map((c) => c.conversationId)
    ).toEqual([]);
    expect(store.unassigned).toEqual([]);
    expect(store.conversationsById.has("v2-new")).toBe(false);
    expect(loadSelectionMock).not.toHaveBeenCalled();
  });

  it("reports a failed compensating delete instead of swallowing it (TODO-03)", async () => {
    seedGroup();
    const store = useChatWorkspaceStore();
    store.upsertLocalConversation({
      conversationId: "v2-new",
      workspaceKey: "ws_a",
      title: "",
      preview: "",
      lastActivityAt: "2026-12-09T00:00:00.000Z",
      unread: false,
      attention: "none",
      runtimeStatus: "idle",
      activeRunId: null,
    });
    approveWorkspaceMock.mockResolvedValue(null);
    deleteConversationMock.mockRejectedValue(new Error("ipc down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
        "Failed to approve workspace for new chat"
      );
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("v2-new"),
        expect.anything()
      );
      // The live row is still cleared — the persisted leftover is what the
      // warning is about, and the next bootstrap reconciles it.
      expect(store.conversationsById.has("v2-new")).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("does not delete anything when the bind itself fails", async () => {
    seedGroup();
    setWorkspaceMock.mockResolvedValue(null);
    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "Failed to bind workspace for new chat"
    );
    expect(deleteConversationMock).not.toHaveBeenCalled();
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
    });
    // The REAL main-process schema (not a hand-built shape) accepts it.
    expect(workspaceSetSchema.safeParse(payload).success).toBe(true);
    expect(approveWorkspaceMock).toHaveBeenCalledWith(7);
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
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(deleteConversationMock).toHaveBeenCalledWith("v2-new");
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
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
    expect(loadSelectionMock).not.toHaveBeenCalled();
  });

  it("propagates the main-process folder denial and selects nothing (TODO-02)", async () => {
    seedGroup();
    setWorkspaceMock.mockRejectedValue(new Error("project_folder_not_found"));

    await expect(createAndSelectWorkspaceChat(TARGET)).rejects.toThrow(
      "project_folder_not_found"
    );
    expect(approveWorkspaceMock).not.toHaveBeenCalled();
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
