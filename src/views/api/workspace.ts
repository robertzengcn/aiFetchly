import { windowInvoke } from "@/views/utils/apirequest";
import {
  AI_WORKSPACE_SET,
  AI_WORKSPACE_GET,
  AI_WORKSPACE_APPROVE,
  AI_WORKSPACE_REVOKE,
  AI_WORKSPACE_LIST,
  DIALOG_PICK_FOLDER,
} from "@/config/channellist";
import type {
  WorkspaceRecord,
  WorkspaceSummary,
} from "@/entityTypes/workspaceTypes";
import type { WorkspaceSetRequestPayload } from "@/schemas/ipc/workspace";

export interface SetWorkspacePayload {
  conversationId: string;
  rootPath: string;
  /** Custom folder label; nullish/empty means "unnamed" (folder-name fallback). */
  label?: string | null;
  /**
   * Strict project binding (sidebar project actions TODO-02): main refuses a
   * missing/replaced folder or a different resolved key with a stable
   * `project_folder_*` code and writes nothing.
   */
  expectedWorkspaceKey?: string;
  inheritProjectApproval?: boolean;
}

/**
 * The ONE place the AI_WORKSPACE_SET wire payload is shaped. The main-process
 * schema (`workspaceSetSchema`) accepts `label` only as a non-empty string or
 * an omitted field — an explicit null is rejected before any binding is
 * attempted — so every nullish/empty variant is dropped here for ALL callers.
 */
function toSetWorkspaceRequest(payload: SetWorkspacePayload): WorkspaceSetRequestPayload {
  const label = typeof payload.label === "string" && payload.label.length > 0
    ? payload.label
    : undefined;
  return {
    conversationId: payload.conversationId,
    rootPath: payload.rootPath,
    ...(label === undefined ? {} : { label }),
    ...(payload.expectedWorkspaceKey
      ? {
          expectedWorkspaceKey: payload.expectedWorkspaceKey,
          ...(payload.inheritProjectApproval ? { inheritProjectApproval: true } : {}),
        }
      : {}),
  };
}

export async function setWorkspace(
  payload: SetWorkspacePayload
): Promise<WorkspaceRecord | null> {
  return windowInvoke(AI_WORKSPACE_SET, toSetWorkspaceRequest(payload));
}

export async function getWorkspace(
  conversationId: string
): Promise<WorkspaceRecord | null> {
  return windowInvoke(AI_WORKSPACE_GET, { conversationId });
}

export async function approveWorkspace(
  id: number
): Promise<WorkspaceRecord | null> {
  return windowInvoke(AI_WORKSPACE_APPROVE, { id });
}

export async function revokeWorkspace(
  id: number
): Promise<WorkspaceRecord | null> {
  return windowInvoke(AI_WORKSPACE_REVOKE, { id });
}

export async function listWorkspaces(
  conversationId: string
): Promise<WorkspaceSummary[]> {
  return windowInvoke(AI_WORKSPACE_LIST, { conversationId });
}

/**
 * Open the native OS folder picker dialog.
 * Returns the selected folder path, or null if the user cancelled.
 */
export async function pickFolder(): Promise<string | null> {
  return (await windowInvoke(DIALOG_PICK_FOLDER)) as string | null;
}
