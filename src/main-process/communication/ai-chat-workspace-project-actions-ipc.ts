import { ipcMain } from "electron";
import {
  AI_CHAT_WORKSPACE_DELETE_PROJECT,
  AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
} from "@/config/channellist";
import {
  deleteProjectRequestSchema,
  openProjectFolderRequestSchema,
} from "@/schemas/ipc/aiChatWorkspace";
import {
  denied,
  getConversationBusyReason,
  ok,
  parsePayload,
} from "@/main-process/communication/ai-chat-workspace-ipc";
import { openDirectoryInExplorer } from "@/utils/openDirectoryInExplorer";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { WorkspaceModule } from "@/modules/WorkspaceModule";
import { getSharedAIChatTitleService } from "@/service/aiChatWorkspaceRuntime";
import { userSafeError } from "@/service/AIChatErrorMapper";
import { aiChatQueueCounters } from "@/service/AIChatQueueCounters";
import type { CommonMessage } from "@/entityTypes/commonType";
import type {
  DeleteProjectResponse,
  OpenProjectFolderResponse,
} from "@/entityTypes/aiChatWorkspaceTypes";

/**
 * Sidebar project folder actions (project-folder-actions design §3.4/§4.3).
 * Neither channel invokes an LLM, so — like AI_WORKSPACE_SET and
 * AI_CHAT_WORKSPACE_DELETE — neither is AI-gated: users must always be able
 * to open their own folders and delete their own local chat history.
 * Communication only: every read/delete goes through a Module.
 */

type ProjectActionName = "project_open_folder" | "project_delete";

/** G03 §18.1: bounded labels only — never paths or project names. */
function countProjectAction(action: ProjectActionName, outcome: string): void {
  aiChatQueueCounters.incrementWorkspace("ai_chat_workspace_action_total", {
    capability: "workspace",
    action,
    outcome,
  });
}

async function handleOpenProjectFolder(
  data: unknown
): Promise<CommonMessage<OpenProjectFolderResponse>> {
  const parsed = openProjectFolderRequestSchema.safeParse(parsePayload(data));
  if (!parsed.success) {
    return denied("Invalid open-project-folder request");
  }
  // The renderer never supplies a path: the key is resolved against the DB.
  const resolvedPath =
    await new WorkspaceModule().resolveCanonicalPathByWorkspaceKey(
      parsed.data.workspaceKey
    );
  if (!resolvedPath) {
    countProjectAction("project_open_folder", "unavailable");
    return denied("project_folder_unavailable");
  }
  const result = await openDirectoryInExplorer(resolvedPath);
  if (!result.ok) {
    countProjectAction("project_open_folder", result.code);
    return denied(`project_folder_${result.code}`);
  }
  countProjectAction("project_open_folder", "opened");
  return ok<OpenProjectFolderResponse>({
    opened: true,
    workspaceKey: parsed.data.workspaceKey,
  });
}

type DeletableMembers =
  | { readonly ok: true; readonly conversationIds: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/**
 * FR-06.3 atomic busy guard: EVERY member conversation is checked BEFORE
 * anything is deleted. One busy conversation denies the whole project.
 */
async function resolveDeletableMembers(
  workspaceKey: string
): Promise<DeletableMembers> {
  const conversationIds =
    await new AIChatConversationModule().listConversationIdsByWorkspaceKey(
      workspaceKey
    );
  for (const conversationId of conversationIds) {
    const reason = await getConversationBusyReason(conversationId);
    if (reason) return { ok: false, reason };
  }
  return { ok: true, conversationIds };
}

async function handleDeleteProject(
  data: unknown
): Promise<CommonMessage<DeleteProjectResponse>> {
  const parsed = deleteProjectRequestSchema.safeParse(parsePayload(data));
  if (!parsed.success) {
    return denied("Invalid delete-project request");
  }
  const workspaceKey = parsed.data.workspaceKey;
  const members = await resolveDeletableMembers(workspaceKey);
  if (!members.ok) {
    countProjectAction("project_delete", "denied_busy");
    return denied(`project_delete_busy: ${members.reason}`);
  }
  // DELETE LOOP — database records only. deleteConversation fences
  // archive/compaction/tool-result scopes and removes messages, bindings and
  // the projection row; nothing here or below touches the filesystem.
  const conversationModule = new AIChatConversationModule();
  for (const conversationId of members.conversationIds) {
    // Titles FR-09: a late naming result can never recreate the conversation.
    getSharedAIChatTitleService().cancelConversation(conversationId);
    await conversationModule.deleteConversation(conversationId);
  }
  countProjectAction("project_delete", "deleted");
  return ok<DeleteProjectResponse>({
    deleted: true,
    workspaceKey,
    deletedConversationIds: members.conversationIds,
    deletedCount: members.conversationIds.length,
  });
}

export function registerAiChatWorkspaceProjectActionsIpcHandlers(): void {
  ipcMain.handle(
    AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
    async (_e, data: unknown): Promise<CommonMessage<OpenProjectFolderResponse>> => {
      try {
        return await handleOpenProjectFolder(data);
      } catch (err) {
        return denied(userSafeError(err));
      }
    }
  );
  ipcMain.handle(
    AI_CHAT_WORKSPACE_DELETE_PROJECT,
    async (_e, data: unknown): Promise<CommonMessage<DeleteProjectResponse>> => {
      try {
        return await handleDeleteProject(data);
      } catch (err) {
        return denied(userSafeError(err));
      }
    }
  );
}
