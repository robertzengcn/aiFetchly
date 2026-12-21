import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import type {
  ConversationSummaryEvent,
  WorkspaceConversationSummary,
  WorkspaceGroupSummary,
} from "@/entityTypes/aiChatWorkspaceTypes";

/**
 * Sidebar project actions TODO-03 — keep a project chat in its folder for the
 * WHOLE creation window.
 *
 * AI_WORKSPACE_SET broadcasts a conversation_updated summary BEFORE the
 * coordinator's local upsert runs, and IPC ordering does not guarantee which
 * of the two the store sees first. An unseen conversation used to be pushed
 * under "Other chats" even when its workspaceKey named a folder that already
 * existed, and the local upsert then only updated that row in place — so the
 * chat flashed in the wrong group until a later bootstrap. When approval
 * fails afterwards, the compensating delete must also clear the live row, and
 * a summary for the discarded chat that lands late must not resurrect it.
 */

vi.mock("@/views/api/aiChatWorkspace", () => ({
  bootstrapWorkspace: vi.fn(),
  subscribeSummaryEvents: vi.fn().mockReturnValue(() => undefined),
  subscribeTitleEvents: vi.fn().mockReturnValue(() => undefined),
}));

import { bootstrapWorkspace, subscribeSummaryEvents } from "@/views/api/aiChatWorkspace";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";

const bootstrapWorkspaceMock = vi.mocked(bootstrapWorkspace);
const subscribeSummaryEventsMock = vi.mocked(subscribeSummaryEvents);

const subscriptionCalls: Array<(event: ConversationSummaryEvent) => void> = [];

function subscriptionCallback():
  | ((event: ConversationSummaryEvent) => void)
  | undefined {
  return subscriptionCalls[subscriptionCalls.length - 1];
}

function summary(
  conversationId: string,
  overrides: Partial<WorkspaceConversationSummary> = {}
): WorkspaceConversationSummary {
  return {
    conversationId,
    workspaceKey: null,
    title: "",
    titleRevision: 0,
    preview: "",
    lastActivityAt: "2026-12-09T00:00:00.000Z",
    unread: false,
    attention: "none",
    runtimeStatus: "idle",
    activeRunId: null,
    ...overrides,
  };
}

function group(
  workspaceKey: string,
  conversations: WorkspaceConversationSummary[]
): WorkspaceGroupSummary {
  return {
    workspaceKey,
    displayName: "",
    canonicalRootPath: "/tmp/project-a",
    approvalState: "approved",
    conversations,
  };
}

/** The redacted summary AI_WORKSPACE_SET broadcasts for the fresh chat. */
function bindEvent(conversationId: string, workspaceKey: string): ConversationSummaryEvent {
  return {
    conversationId,
    workspaceKey,
    runtimeStatus: "idle",
    attention: "none",
    unread: false,
    lastActivityAt: "2026-12-09T00:00:01.000Z",
    reason: "conversation_updated",
  };
}

function newChatRow(conversationId: string, workspaceKey: string): WorkspaceConversationSummary {
  return summary(conversationId, { workspaceKey });
}

function folderIds(store: ReturnType<typeof useChatWorkspaceStore>, workspaceKey: string): string[] {
  return (
    store.workspaces.find((g) => g.workspaceKey === workspaceKey)?.conversations.map(
      (c) => c.conversationId
    ) ?? []
  );
}

function everywhere(store: ReturnType<typeof useChatWorkspaceStore>, conversationId: string): number {
  const inGroups = store.workspaces.reduce(
    (n, g) => n + g.conversations.filter((c) => c.conversationId === conversationId).length,
    0
  );
  const inUnassigned = store.unassigned.filter((c) => c.conversationId === conversationId).length;
  return inGroups + inUnassigned;
}

beforeEach(() => {
  window.localStorage?.clear();
  setActivePinia(createPinia());
  bootstrapWorkspaceMock.mockReset();
  bootstrapWorkspaceMock.mockResolvedValue({
    workspaces: [group("ws_a", [summary("v2-a1", { workspaceKey: "ws_a" })])],
    unassigned: [],
    selectedConversationId: null,
  });
  subscribeSummaryEventsMock.mockReset();
  subscribeSummaryEventsMock.mockImplementation((cb): (() => void) => {
    subscriptionCalls.push(cb);
    return (): void => undefined;
  });
  subscriptionCalls.length = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("chatWorkspace store — project chat placement during creation (TODO-03)", () => {
  it("places a bind summary that lands BEFORE the local upsert straight into the existing folder", async () => {
    const store = useChatWorkspaceStore();
    await store.bootstrap();

    subscriptionCallback()?.(bindEvent("v2-new", "ws_a"));

    expect(folderIds(store, "ws_a")).toEqual(["v2-new", "v2-a1"]);
    expect(store.unassigned).toEqual([]);

    // The coordinator's local upsert then finds the row and must not duplicate it.
    store.upsertLocalConversation(newChatRow("v2-new", "ws_a"));
    expect(everywhere(store, "v2-new")).toBe(1);
    expect(folderIds(store, "ws_a")).toEqual(["v2-new", "v2-a1"]);

    // The authoritative re-projection still runs (debounced) and reconciles.
    bootstrapWorkspaceMock.mockResolvedValueOnce({
      workspaces: [group("ws_a", [newChatRow("v2-new", "ws_a"), summary("v2-a1", { workspaceKey: "ws_a" })])],
      unassigned: [],
      selectedConversationId: null,
    });
    await vi.advanceTimersByTimeAsync(600);
    expect(bootstrapWorkspaceMock).toHaveBeenCalledTimes(2);
    expect(everywhere(store, "v2-new")).toBe(1);
  });

  it("keeps the chat exactly once when the bind summary lands AFTER the local upsert", async () => {
    const store = useChatWorkspaceStore();
    await store.bootstrap();

    store.upsertLocalConversation(newChatRow("v2-new", "ws_a"));
    subscriptionCallback()?.(bindEvent("v2-new", "ws_a"));

    expect(everywhere(store, "v2-new")).toBe(1);
    expect(folderIds(store, "ws_a")).toEqual(["v2-new", "v2-a1"]);
    expect(store.unassigned).toEqual([]);
  });

  it("moves an existing Other-chats row into its folder as soon as an event names a known folder", async () => {
    const store = useChatWorkspaceStore();
    bootstrapWorkspaceMock.mockResolvedValueOnce({
      workspaces: [group("ws_a", [])],
      unassigned: [summary("v2-late")],
      selectedConversationId: null,
    });
    await store.bootstrap();
    expect(store.conversationsById.has("v2-late")).toBe(true);

    subscriptionCallback()?.(bindEvent("v2-late", "ws_a"));

    expect(folderIds(store, "ws_a")).toEqual(["v2-late"]);
    expect(store.unassigned).toEqual([]);
    expect(store.conversationsById.get("v2-late")?.workspaceKey).toBe("ws_a");
  });

  it("still leaves the row under Other chats when the folder is unknown until the refresh", async () => {
    const store = useChatWorkspaceStore();
    await store.bootstrap();
    store.workspaces = [];

    subscriptionCallback()?.(bindEvent("v2-new", "ws_unseen"));

    expect(store.unassigned.map((c) => c.conversationId)).toEqual(["v2-new"]);
  });

  it("discardLocalConversation removes the row everywhere and a late summary cannot resurrect it", async () => {
    const store = useChatWorkspaceStore();
    await store.bootstrap();
    subscriptionCallback()?.(bindEvent("v2-new", "ws_a"));
    expect(everywhere(store, "v2-new")).toBe(1);

    store.discardLocalConversation("v2-new");

    expect(everywhere(store, "v2-new")).toBe(0);
    expect(store.conversationsById.has("v2-new")).toBe(false);
    // Sibling rows are untouched.
    expect(store.conversationsById.get("v2-a1")).toBeDefined();

    subscriptionCallback()?.(bindEvent("v2-new", "ws_a"));
    expect(everywhere(store, "v2-new")).toBe(0);
    expect(store.conversationsById.has("v2-new")).toBe(false);
  });

  it("clears the discard guard on the next bootstrap so a re-projected conversation can render", async () => {
    const store = useChatWorkspaceStore();
    await store.bootstrap();
    store.upsertLocalConversation(newChatRow("v2-new", "ws_a"));
    store.discardLocalConversation("v2-new");

    bootstrapWorkspaceMock.mockResolvedValue({
      workspaces: [group("ws_a", [summary("v2-a1", { workspaceKey: "ws_a" }), newChatRow("v2-new", "ws_a")])],
      unassigned: [],
      selectedConversationId: null,
    });
    await store.bootstrap();

    expect(folderIds(store, "ws_a")).toEqual(["v2-a1", "v2-new"]);
  });

  it("removeWorkspaceLocally drops the folder, its prefs and its rows (TODO-06)", () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [group("ws_a", [summary("v2-a1", { workspaceKey: "ws_a" })]), group("ws_b", [])];
    store.pinWorkspace("ws_a");
    store.collapseWorkspace("ws_a");

    store.removeWorkspaceLocally("ws_a");

    expect(store.workspaces.map((g) => g.workspaceKey)).toEqual(["ws_b"]);
    expect(store.pinnedWorkspaceKeys).toEqual([]);
    expect(store.collapsedWorkspaceKeys.has("ws_a")).toBe(false);
  });

  it("ignores an unknown id and leaves every other row untouched", () => {
    const store = useChatWorkspaceStore();
    store.workspaces = [group("ws_a", [summary("v2-a1", { workspaceKey: "ws_a" })])];

    store.discardLocalConversation("v2-ghost");

    expect(folderIds(store, "ws_a")).toEqual(["v2-a1"]);
  });
});
