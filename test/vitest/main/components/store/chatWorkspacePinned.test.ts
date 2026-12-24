import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

vi.mock("@/views/api/aiChatWorkspace", () => ({
  bootstrapWorkspace: vi.fn().mockResolvedValue({
    workspaces: [],
    unassigned: [],
    selectedConversationId: null,
  }),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import type {
  WorkspaceConversationSummary,
  WorkspaceGroupSummary,
} from "@/entityTypes/aiChatWorkspaceTypes";

const PINNED_PREFS_KEY = "aiChatWorkspace.pinnedWorkspaces";
const COLLAPSED_PREFS_KEY = "aiChatWorkspace.collapsedWorkspaces";

function summary(
  conversationId: string,
  workspaceKey: string | null,
  title = `Chat ${conversationId}`
): WorkspaceConversationSummary {
  return {
    conversationId,
    workspaceKey,
    title,
    titleRevision: 0,
    preview: "",
    lastActivityAt: "2026-12-09T00:00:00.000Z",
    unread: false,
    attention: "none",
    runtimeStatus: "idle",
    activeRunId: null,
  };
}

function group(workspaceKey: string, title: string): WorkspaceGroupSummary {
  return {
    workspaceKey,
    displayName: title,
    canonicalRootPath: `/tmp/${workspaceKey}`,
    approvalState: "approved",
    conversations: [summary(`v2-${workspaceKey}`, workspaceKey, title)],
  };
}

function store(): ReturnType<typeof useChatWorkspaceStore> {
  return useChatWorkspaceStore();
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
});

describe("chatWorkspace store — pin persistence (FR-05.1/05.2/05.4)", () => {
  it("pins in click order, deduplicates, and persists to localStorage", () => {
    const s = store();
    s.pinWorkspace("ws_a");
    s.pinWorkspace("ws_b");
    s.pinWorkspace("ws_a");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_a", "ws_b"]);
    expect(JSON.parse(localStorage.getItem(PINNED_PREFS_KEY) ?? "[]")).toEqual([
      "ws_a",
      "ws_b",
    ]);
    expect(s.isWorkspacePinned("ws_a")).toBe(true);
    expect(s.isWorkspacePinned("ws_c")).toBe(false);
  });

  it("unpins and toggles", () => {
    const s = store();
    s.pinWorkspace("ws_a");
    s.pinWorkspace("ws_b");
    s.unpinWorkspace("ws_a");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_b"]);
    s.toggleWorkspacePinned("ws_a");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_b", "ws_a"]);
    s.toggleWorkspacePinned("ws_b");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_a"]);
  });

  it("restores pin state after a store re-init (app restart)", () => {
    store().pinWorkspace("ws_a");
    setActivePinia(createPinia());
    expect(store().pinnedWorkspaceKeys).toEqual(["ws_a"]);
  });

  it("degrades to a clean list on corrupted or non-array JSON", () => {
    for (const raw of [
      "{not json",
      '{"a":1}',
      "42",
      '[1,2,"", "ws_a", "ws_a", null]',
    ]) {
      window.localStorage?.clear();
      localStorage.setItem(PINNED_PREFS_KEY, raw);
      setActivePinia(createPinia());
      const s = store();
      expect(Array.isArray(s.pinnedWorkspaceKeys)).toBe(true);
      // Non-strings, empty strings and duplicates are dropped.
      expect(s.pinnedWorkspaceKeys.every((k) => typeof k === "string" && k)).toBe(
        true
      );
      expect(new Set(s.pinnedWorkspaceKeys).size).toBe(s.pinnedWorkspaceKeys.length);
    }
  });
});

describe("chatWorkspace store — pinned / unpinned partition (FR-05.3/05.5)", () => {
  it("partitions visible groups without duplication and keeps pin order", () => {
    const s = store();
    s.workspaces = [
      group("ws_a", "Alpha"),
      group("ws_b", "Beta"),
      group("ws_c", "Gamma"),
    ];
    s.pinWorkspace("ws_c");
    s.pinWorkspace("ws_a");
    expect(s.pinnedWorkspaceGroups.map((g) => g.workspaceKey)).toEqual([
      "ws_c",
      "ws_a",
    ]);
    expect(s.unpinnedWorkspaceGroups.map((g) => g.workspaceKey)).toEqual(["ws_b"]);
    const all = [
      ...s.pinnedWorkspaceGroups,
      ...s.unpinnedWorkspaceGroups,
    ].map((g) => g.workspaceKey);
    expect(new Set(all).size).toBe(3);
  });

  it("silently ignores stale keys that match no loaded workspace", () => {
    const s = store();
    s.workspaces = [group("ws_a", "Alpha")];
    s.pinWorkspace("ws_ghost");
    s.pinWorkspace("ws_a");
    expect(s.pinnedWorkspaceGroups.map((g) => g.workspaceKey)).toEqual(["ws_a"]);
    expect(s.unpinnedWorkspaceGroups).toEqual([]);
  });

  it("applies search filtering identically to pinned and unpinned folders", () => {
    const s = store();
    s.workspaces = [group("ws_a", "Alpha"), group("ws_b", "Beta")];
    s.pinWorkspace("ws_a");
    s.toggleWorkspaceCollapsed("ws_a");

    // Existing search semantics: every folder stays visible with filtered rows,
    // and a collapsed folder auto-expands to reveal matches. The Pinned
    // section inherits exactly that behaviour from the same projection.
    s.searchQuery = "alpha";
    expect(s.pinnedWorkspaceGroups[0]).toMatchObject({
      workspaceKey: "ws_a",
      collapsed: false,
      totalCount: 1,
    });
    expect(s.unpinnedWorkspaceGroups[0]).toMatchObject({
      workspaceKey: "ws_b",
      collapsed: false,
      totalCount: 0,
    });
    expect(s.unpinnedWorkspaceGroups[0].conversations).toEqual([]);

    s.searchQuery = "beta";
    expect(s.pinnedWorkspaceGroups[0]).toMatchObject({
      workspaceKey: "ws_a",
      totalCount: 0,
    });
    expect(s.pinnedWorkspaceGroups[0].conversations).toEqual([]);
    expect(s.unpinnedWorkspaceGroups[0]).toMatchObject({
      workspaceKey: "ws_b",
      totalCount: 1,
    });
  });
});

describe("chatWorkspace store — expand / collapse / removeWorkspacePrefs", () => {
  it("expandWorkspace removes a collapsed key and is a no-op when expanded", () => {
    const s = store();
    s.toggleWorkspaceCollapsed("ws_a");
    expect(s.collapsedWorkspaceKeys.has("ws_a")).toBe(true);
    s.expandWorkspace("ws_a");
    expect(s.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
    expect(JSON.parse(localStorage.getItem(COLLAPSED_PREFS_KEY) ?? "[]")).toEqual([]);
    s.expandWorkspace("ws_a");
    expect(s.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
  });

  it("collapseWorkspace adds the key once and never toggles", () => {
    const s = store();
    s.collapseWorkspace("ws_a");
    s.collapseWorkspace("ws_a");
    expect([...s.collapsedWorkspaceKeys]).toEqual(["ws_a"]);
  });

  it("removeWorkspacePrefs clears both pinned and collapsed state", () => {
    const s = store();
    s.pinWorkspace("ws_a");
    s.pinWorkspace("ws_b");
    s.toggleWorkspaceCollapsed("ws_a");
    s.removeWorkspacePrefs("ws_a");
    expect(s.pinnedWorkspaceKeys).toEqual(["ws_b"]);
    expect(s.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
    expect(JSON.parse(localStorage.getItem(PINNED_PREFS_KEY) ?? "[]")).toEqual([
      "ws_b",
    ]);
  });
});

describe("chatWorkspace store — upsertLocalConversation placement (FR-02 / design §5.4)", () => {
  it("places a workspace-bound row directly into its folder", () => {
    const s = store();
    s.workspaces = [group("ws_a", "Alpha"), group("ws_b", "Beta")];
    s.upsertLocalConversation({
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
    const alpha = s.workspaces.find((g) => g.workspaceKey === "ws_a");
    expect(alpha?.conversations.map((c) => c.conversationId)).toEqual([
      "v2-new",
      "v2-ws_a",
    ]);
    expect(s.unassigned).toEqual([]);
    expect(s.conversationsById.get("v2-new")?.workspaceKey).toBe("ws_a");
  });

  it("keeps unassigned and unseen-workspace rows under Other chats", () => {
    const s = store();
    s.upsertLocalConversation({
      conversationId: "v2-unassigned",
      workspaceKey: null,
      title: "",
      preview: "",
      lastActivityAt: "2026-12-09T00:00:00.000Z",
      unread: false,
      attention: "none",
      runtimeStatus: "idle",
      activeRunId: null,
    });
    s.upsertLocalConversation({
      conversationId: "v2-unseen",
      workspaceKey: "ws_unseen",
      title: "",
      preview: "",
      lastActivityAt: "2026-12-09T00:00:00.000Z",
      unread: false,
      attention: "none",
      runtimeStatus: "idle",
      activeRunId: null,
    });
    expect(s.unassigned.map((c) => c.conversationId).sort()).toEqual([
      "v2-unassigned",
      "v2-unseen",
    ]);
    expect(s.workspaces).toEqual([]);
  });
});
