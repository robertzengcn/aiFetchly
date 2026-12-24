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
  getConversationBusyState,
  ok,
  parsePayload,
} from "@/main-process/communication/ai-chat-workspace-ipc";
import { openDirectoryInExplorer } from "@/utils/openDirectoryInExplorer";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { WorkspaceModule } from "@/modules/WorkspaceModule";
import {
  tryFenceIdleConversations,
  tryLockProjectDeletion,
} from "@/service/ConversationDeletionFence";
import { sameProjectMembership } from "@/entityTypes/aiChatWorkspaceTypes";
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
    countProjectAction("project_open_folder", "failed");
    return denied("project_folder_unavailable");
  }
  const result = await openDirectoryInExplorer(resolvedPath);
  if (!result.ok) {
    // Design §9: bounded outcomes only — every terminal open failure
    // (missing, not a folder, inaccessible, invalid, helper exit) is `failed`.
    countProjectAction("project_open_folder", "failed");
    return denied(`project_folder_${result.code}`);
  }
  countProjectAction("project_open_folder", result.unconfirmed ? "unconfirmed" : "opened");
  return ok<OpenProjectFolderResponse>({
    opened: !result.unconfirmed,
    workspaceKey: parsed.data.workspaceKey,
  });
}

// ---------------------------------------------------------------------------
// delete project
// ---------------------------------------------------------------------------

function denyProjectDelete(
  reason: string,
  outcome: "denied_busy" | "failed"
): CommonMessage<never> {
  countProjectAction("project_delete", outcome);
  return denied(reason);
}

async function deleteConfirmedProject(
  workspaceKey: string,
  expectedConversationIds: readonly string[]
): Promise<CommonMessage<DeleteProjectResponse>> {
  const conversations = new AIChatConversationModule();
  const members = await conversations.listConversationIdsByWorkspaceKey(workspaceKey);
  if (!sameProjectMembership(members, expectedConversationIds)) {
    return denyProjectDelete(`project_delete_membership_changed: ${members.length}`, "failed");
  }
  const release = tryFenceIdleConversations(members);
  if (!release) {
    return denyProjectDelete("project_delete_busy: active (admission in progress)", "denied_busy");
  }
  try {
    const projectPaths = await conversations.listProjectPaths(workspaceKey);
    for (const id of members) {
      const state = await getConversationBusyState(id);
      if (state.busyReason) {
        return denyProjectDelete(
          `project_delete_busy: ${state.busyKind ?? "active"} (${state.busyReason})`,
          "denied_busy"
        );
      }
      if (state.unverifiableReason) {
        return denyProjectDelete("project_delete_unverifiable", "failed");
      }
    }

    // One transaction rechecks exact membership and durable writers. A
    // denial or error rolls the whole project back before cleanup begins.
    const committed = await conversations.commitProjectDeletion(workspaceKey, members);
    if (committed.kind === "changed") {
      return denyProjectDelete(`project_delete_membership_changed: ${committed.count}`, "failed");
    }
    if (committed.kind === "busy") {
      return denyProjectDelete(`project_delete_busy: ${committed.owner} (durable execution)`, "denied_busy");
    }

    let cleanupFailureCount = 0;
    for (const id of members) {
      try {
        getSharedAIChatTitleService().cancelConversation(id);
      } catch {
        cleanupFailureCount += 1;
      }
    }
    try {
      cleanupFailureCount += conversations.cleanupDeletedProject(members, projectPaths);
    } catch {
      cleanupFailureCount += 1;
    }
    countProjectAction("project_delete", "deleted");
    return ok({
      deleted: true,
      workspaceKey,
      deletedConversationIds: members,
      deletedCount: members.length,
      cleanupFailureCount,
      movedConversationIds: [],
      joinedConversationIds: [],
    });
  } finally {
    release();
  }
}

async function handleDeleteProject(
  data: unknown
): Promise<CommonMessage<DeleteProjectResponse>> {
  const parsed = deleteProjectRequestSchema.safeParse(parsePayload(data));
  if (!parsed.success) return denied("Invalid delete-project request");

  const { workspaceKey, expectedConversationIds } = parsed.data;
  const release = tryLockProjectDeletion(workspaceKey);
  if (!release) return denyProjectDelete("project_delete_unverifiable", "failed");

  try {
    return await deleteConfirmedProject(workspaceKey, expectedConversationIds);
  } finally {
    release();
  }
}

export function registerAiChatWorkspaceProjectActionsIpcHandlers(): void {
  ipcMain.handle(
    AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
    async (_e, data: unknown): Promise<CommonMessage<OpenProjectFolderResponse>> => {
      try {
        return await handleOpenProjectFolder(data);
      } catch (err) {
        // Exception paths are terminal failures too (TODO-08).
        countProjectAction("project_open_folder", "failed");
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
        countProjectAction("project_delete", "failed");
        return denied(userSafeError(err));
      }
    }
  );
}
