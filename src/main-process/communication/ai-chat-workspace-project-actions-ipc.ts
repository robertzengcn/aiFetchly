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
import { fenceConversations } from "@/service/ConversationDeletionFence";
import { getSharedAIChatTitleService } from "@/service/aiChatWorkspaceRuntime";
import { userSafeError } from "@/service/AIChatErrorMapper";
import { aiChatQueueCounters } from "@/service/AIChatQueueCounters";
import type { CommonMessage } from "@/entityTypes/commonType";
import type {
  DeleteProjectFailureProgress,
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
    // Design §9: bounded outcomes only — every terminal open failure
    // (missing, not a folder, inaccessible, invalid, helper exit) is `failed`.
    countProjectAction("project_open_folder", "failed");
    return denied(`project_folder_${result.code}`);
  }
  countProjectAction("project_open_folder", "opened");
  return ok<OpenProjectFolderResponse>({
    opened: true,
    workspaceKey: parsed.data.workspaceKey,
  });
}

// ---------------------------------------------------------------------------
// delete project
// ---------------------------------------------------------------------------

type MembershipCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: string };

type PreflightCheck =
  | { readonly ok: true; readonly conversationIds: readonly string[] }
  | { readonly ok: false; readonly reason: string };

type DeleteLoopOutcome =
  | {
      readonly ok: true;
      readonly deleted: readonly string[];
      readonly moved: readonly string[];
      readonly joined: readonly string[];
      /** TODO-06: best-effort conversation-scoped cleanup steps that failed. */
      readonly cleanupFailures: number;
    }
  | {
      readonly ok: false;
      readonly deleted: readonly string[];
      readonly moved: readonly string[];
      readonly failedConversationId: string | null;
      readonly reason: string;
    };

/** Exact set equality — the confirmed membership must match, not just the count. */
function sameMembership(
  current: readonly string[],
  expected: readonly string[]
): boolean {
  if (current.length !== expected.length) return false;
  const expectedSet = new Set(expected);
  return current.every((id) => expectedSet.has(id));
}

/**
 * TODO-05: the membership the user confirmed must still be the project's
 * membership at confirmation time. A chat that joined or left in between
 * (a `+` click, a re-binding, another window) means the user confirmed a
 * different set than the one about to be destroyed — ask again.
 */
function checkConfirmedMembership(
  current: readonly string[],
  expected: readonly string[] | undefined
): MembershipCheck {
  if (expected === undefined || sameMembership(current, expected)) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: `project_delete_membership_changed: ${current.length}`,
  };
}

/**
 * A member is only deletable when EVERY execution owner is verifiably idle.
 * A lookup that cannot be completed is a retriable denial (TODO-05) — never
 * "idle" — because the alternative is deleting under a live writer.
 */
async function denyReasonForMember(
  conversationId: string
): Promise<string | null> {
  const state = await getConversationBusyState(conversationId);
  if (state.busyReason) {
    return `project_delete_busy: ${state.busyKind ?? "active"} (${state.busyReason})`;
  }
  if (state.unverifiableReason) {
    return `project_delete_unverifiable: ${state.unverifiableReason}`;
  }
  return null;
}

/**
 * FR-06.3 atomic busy guard: EVERY member conversation is checked BEFORE
 * anything is deleted. One busy (or unverifiable) conversation denies the
 * whole project.
 */
async function resolveDeletableMembers(
  workspaceKey: string,
  expectedConversationIds: readonly string[] | undefined
): Promise<PreflightCheck> {
  const conversationIds =
    await new AIChatConversationModule().listConversationIdsByWorkspaceKey(
      workspaceKey
    );
  const membership = checkConfirmedMembership(
    conversationIds,
    expectedConversationIds
  );
  if (!membership.ok) return { ok: false, reason: membership.reason };
  for (const conversationId of conversationIds) {
    const reason = await denyReasonForMember(conversationId);
    if (reason) return { ok: false, reason };
  }
  return { ok: true, conversationIds };
}

function failureProgress(
  workspaceKey: string,
  outcome: { readonly deleted: readonly string[]; readonly moved: readonly string[] },
  failedConversationId: string | null
): DeleteProjectFailureProgress {
  return {
    workspaceKey,
    deletedConversationIds: outcome.deleted,
    movedConversationIds: outcome.moved,
    failedConversationId,
  };
}

/**
 * DELETE LOOP — database records only. deleteConversation fences
 * archive/compaction/tool-result scopes and removes messages, bindings and
 * the projection row; nothing here or below touches the filesystem.
 *
 * TODO-05: membership and busy state are re-read IMMEDIATELY before each
 * destructive step. A member that left the project meanwhile is skipped
 * (reported as moved); one that became busy stops the loop with the exact
 * progress so far (TODO-06) instead of deleting under a writer. Run
 * admission for every member is fenced for the whole loop, so an idle member
 * cannot become active between its check and its delete.
 */
async function deleteMembers(
  workspaceKey: string,
  conversationIds: readonly string[]
): Promise<DeleteLoopOutcome> {
  const conversationModule = new AIChatConversationModule();
  const deleted: string[] = [];
  const moved: string[] = [];
  let cleanupFailures = 0;
  for (const conversationId of conversationIds) {
    const membersNow =
      await conversationModule.listConversationIdsByWorkspaceKey(workspaceKey);
    if (!membersNow.includes(conversationId)) {
      moved.push(conversationId);
      continue;
    }
    const reason = await denyReasonForMember(conversationId);
    if (reason) {
      return {
        ok: false,
        deleted,
        moved,
        failedConversationId: conversationId,
        reason,
      };
    }
    // Titles FR-09: a late naming result can never recreate the conversation.
    getSharedAIChatTitleService().cancelConversation(conversationId);
    try {
      cleanupFailures += (
        await conversationModule.deleteConversation(conversationId)
      ).cleanupFailures;
    } catch (err) {
      return {
        ok: false,
        deleted,
        moved,
        failedConversationId: conversationId,
        reason: `project_delete_failed: ${userSafeError(err)}`,
      };
    }
    deleted.push(conversationId);
  }
  const remaining =
    await conversationModule.listConversationIdsByWorkspaceKey(workspaceKey);
  const confirmed = new Set(conversationIds);
  return {
    ok: true,
    deleted,
    moved,
    joined: remaining.filter((id) => !confirmed.has(id)),
    cleanupFailures,
  };
}

async function handleDeleteProject(
  data: unknown
): Promise<CommonMessage<DeleteProjectResponse | DeleteProjectFailureProgress>> {
  const parsed = deleteProjectRequestSchema.safeParse(parsePayload(data));
  if (!parsed.success) {
    return denied("Invalid delete-project request");
  }
  const { workspaceKey, expectedConversationIds } = parsed.data;
  const members = await resolveDeletableMembers(
    workspaceKey,
    expectedConversationIds
  );
  if (!members.ok) {
    const outcome = members.reason.startsWith("project_delete_busy")
      ? "denied_busy"
      : members.reason.startsWith("project_delete_membership_changed")
        ? "membership_changed"
        : "denied_unverifiable";
    countProjectAction("project_delete", outcome);
    return denied(members.reason);
  }
  // Fence admission for EVERY member before the first destructive step.
  const release = fenceConversations(members.conversationIds);
  let outcome: DeleteLoopOutcome;
  try {
    outcome = await deleteMembers(workspaceKey, members.conversationIds);
  } finally {
    release();
  }
  if (!outcome.ok) {
    countProjectAction(
      "project_delete",
      outcome.reason.startsWith("project_delete_busy")
        ? "denied_busy"
        : "failed"
    );
    return {
      status: false,
      msg: outcome.reason,
      data: failureProgress(
        workspaceKey,
        outcome,
        outcome.failedConversationId
      ),
    };
  }
  countProjectAction("project_delete", "deleted");
  return ok<DeleteProjectResponse>({
    deleted: true,
    workspaceKey,
    deletedConversationIds: outcome.deleted,
    deletedCount: outcome.deleted.length,
    cleanupFailureCount: outcome.cleanupFailures,
    movedConversationIds: outcome.moved,
    joinedConversationIds: outcome.joined,
  });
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
    async (_e, data: unknown): Promise<CommonMessage<DeleteProjectResponse | DeleteProjectFailureProgress>> => {
      try {
        return await handleDeleteProject(data);
      } catch (err) {
        countProjectAction("project_delete", "failed");
        return denied(userSafeError(err));
      }
    }
  );
}
