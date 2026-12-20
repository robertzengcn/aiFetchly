import { inject, type InjectionKey } from "vue";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import { useSelectedConversationStore } from "@/views/store/selectedConversation";
import { useChatModelsStore } from "@/views/store/chatModels";
import {
  createWorkspaceConversationId,
  deleteConversation,
} from "@/views/api/aiChatWorkspace";
import { approveWorkspace, setWorkspace } from "@/views/api/workspace";
import type { WorkspaceConversationSummary } from "@/entityTypes/aiChatWorkspaceTypes";

/**
 * Conversation-selection contract between the persistent authenticated
 * layout and the chat center surface (chat-first shell design §8.4).
 *
 * The LAYOUT owns selection events because the sidebar persists outside the
 * chat center; the surface consumes this API via provide/inject so a sidebar
 * interaction and the surface's own empty-state affordances share one path.
 */
export interface ChatWorkspaceSelectionApi {
  /** Select a conversation, routing to the chat center first if needed. */
  openConversation(conversationId: string): Promise<void>;
  /**
   * Create + select a fresh conversation, routing to the chat center. With a
   * `target` project the chat is bound to that folder first (sidebar project
   * actions FR-02).
   */
  createChat(target?: CreateProjectChatTarget): Promise<string>;
}

/**
 * Sidebar project actions FR-02: the project folder a new chat is created in.
 * `rootPath` is the folder's authoritative canonical path; `approvalState`
 * decides whether the binding inherits the folder's approval.
 */
export interface CreateProjectChatTarget {
  readonly workspaceKey: string;
  readonly rootPath: string;
  readonly label?: string | null;
  readonly approvalState?: string;
}

export const CHAT_WORKSPACE_SELECTION_KEY: InjectionKey<ChatWorkspaceSelectionApi> =
  Symbol("chat-workspace-selection");

export function useChatWorkspaceSelection(): ChatWorkspaceSelectionApi | null {
  return inject(CHAT_WORKSPACE_SELECTION_KEY, null);
}

/** The locally registered row of a brand-new, still-empty conversation. */
type NewConversationRow = Omit<WorkspaceConversationSummary, "titleRevision">;

function newConversationRow(
  conversationId: string,
  workspaceKey: string | null
): NewConversationRow {
  return {
    conversationId,
    workspaceKey,
    title: "",
    preview: "",
    lastActivityAt: new Date().toISOString(),
    unread: false,
    attention: "none",
    runtimeStatus: "idle",
    activeRunId: null,
  };
}

/**
 * Bind a fresh conversation to `target` through the authoritative workspace
 * path (design §1.3 A): `setWorkspace` + conditional `approveWorkspace` run
 * BEFORE `loadSelection`, so `useConversationWorkspace` resolves the approved
 * workspace with zero race. Throws on failure so no phantom chat is selected.
 */
async function bindConversationToProject(
  conversationId: string,
  target: CreateProjectChatTarget
): Promise<void> {
  const workspaceStore = useChatWorkspaceStore();
  // An unnamed folder sends NO label (the strict AI_WORKSPACE_SET schema
  // rejects `label: null`, TODO-01): the sidebar then falls back to the
  // folder name derived from the canonical path.
  const created = await setWorkspace({
    conversationId,
    rootPath: target.rootPath,
    ...(target.label ? { label: target.label } : {}),
  });
  if (!created) {
    throw new Error("Failed to bind workspace for new chat");
  }
  if (target.approvalState === "approved") {
    const approved = await approveWorkspace(created.id).catch(() => null);
    if (!approved) {
      // FR-02.3: the binding + projection row already exist — remove them so
      // no empty "phantom" chat lingers in the folder after the next
      // bootstrap (best effort; the approval failure is what the user sees).
      await deleteConversation(conversationId).catch(() => undefined);
      throw new Error("Failed to approve workspace for new chat");
    }
  }
  const workspaceKey = created.workspaceKey ?? target.workspaceKey;
  workspaceStore.expandWorkspace(workspaceKey);
  workspaceStore.upsertLocalConversation(
    newConversationRow(conversationId, workspaceKey)
  );
}

/**
 * Create a local conversation row, register it in the sidebar projection,
 * and run the selection handshake. Shared by the layout coordinator and the
 * surface fallback so behavior can never drift.
 */
export async function createAndSelectWorkspaceChat(
  target?: CreateProjectChatTarget
): Promise<string> {
  const workspaceStore = useChatWorkspaceStore();
  const selectedStore = useSelectedConversationStore();
  // Refresh the model list so newly-added server-side models appear in the
  // selector when starting a new conversation (AiChatV2 parity).
  useChatModelsStore().requestRefresh();
  const id = createWorkspaceConversationId();
  if (target) {
    await bindConversationToProject(id, target);
  } else {
    workspaceStore.upsertLocalConversation(newConversationRow(id, null));
  }
  await selectedStore.loadSelection(id);
  return id;
}
