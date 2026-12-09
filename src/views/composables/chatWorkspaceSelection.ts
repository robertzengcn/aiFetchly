import { inject, type InjectionKey } from "vue";
import { useChatWorkspaceStore } from "@/views/store/chatWorkspace";
import { useSelectedConversationStore } from "@/views/store/selectedConversation";
import { useChatModelsStore } from "@/views/store/chatModels";
import { createWorkspaceConversationId } from "@/views/api/aiChatWorkspace";
import { createDefaultChatWorkspace } from "@/views/api/workspace";
import type { WorkspaceRecord } from "@/entityTypes/workspaceTypes";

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
  /** Create + select a fresh conversation, routing to the chat center. */
  createChat(): Promise<string>;
}

export const CHAT_WORKSPACE_SELECTION_KEY: InjectionKey<ChatWorkspaceSelectionApi> =
  Symbol("chat-workspace-selection");

export function useChatWorkspaceSelection(): ChatWorkspaceSelectionApi | null {
  return inject(CHAT_WORKSPACE_SELECTION_KEY, null);
}

/**
 * Create a conversation with an approved workspace, register it in the sidebar,
 * and run the selection handshake. Shared by the layout coordinator and the
 * surface fallback so behavior can never drift.
 */
export async function createAndSelectWorkspaceChat(): Promise<string> {
  const workspaceStore = useChatWorkspaceStore();
  const selectedStore = useSelectedConversationStore();
  // Refresh the model list so newly-added server-side models appear in the
  // selector when starting a new conversation (AiChatV2 parity).
  useChatModelsStore().requestRefresh();
  // A later click or selection owns the view while workspace creation is pending.
  const generation = workspaceStore.nextGeneration();
  let workspace: WorkspaceRecord | null = null;
  try {
    workspace = await createDefaultChatWorkspace();
  } catch {
    // Let the chat open with the existing picker if the default folder is unavailable.
  }
  const id = workspace?.conversationId ?? createWorkspaceConversationId();
  workspaceStore.upsertLocalConversation({
    conversationId: id,
    workspaceKey: workspace?.workspaceKey ?? null,
    title: "",
    preview: "",
    lastActivityAt: new Date().toISOString(),
    unread: false,
    attention: "none",
    runtimeStatus: "idle",
    activeRunId: null,
  });
  if (generation === workspaceStore.selectionGeneration) {
    await selectedStore.loadSelection(id);
  }
  return id;
}
