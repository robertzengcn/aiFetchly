import { BrowserWindow } from "electron";
import { z } from "zod";
import { lazySchema } from "@/utils/lazySchema";
import { getNativeDialogService } from "@/service/dialogs/NativeDialogServiceProvider";
import {
  AI_WORKSPACE_SET,
  AI_WORKSPACE_GET,
  AI_WORKSPACE_APPROVE,
  AI_WORKSPACE_REVOKE,
  AI_WORKSPACE_LIST,
  DIALOG_PICK_FOLDER,
} from "@/config/channellist";
import { WorkspaceModule } from "@/modules/WorkspaceModule";
import { registerValidatedHandler } from "@/main-process/communication/_shared/registerValidatedHandler";
import { byIdInputSchema, noInputSchema } from "@/schemas/ipc/_shared/common";
import { workspaceSetSchema } from "@/schemas/ipc/workspace";
import type { WorkspaceRecord } from "@/entityTypes/workspaceTypes";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { sharedWorkspaceEventRouter } from "@/service/aiChatWorkspaceRuntime";

// WS-1 R1.5: input schemas (replacing the manual safeParse + typeof checks).
const workspaceSetRequestSchema = lazySchema(() => workspaceSetSchema);
const conversationIdSchema = lazySchema(() =>
  z.strictObject({ conversationId: z.string() })
);

/**
 * Test-only: reset module cache so the next handler call builds a fresh
 * WorkspaceModule against newly installed mocks. Never call from production.
 */
export function _resetAIWorkspaceSingletonsForTesting(): void {
  // WorkspaceModule is cheap to construct; no persistent singleton to clear.
}

/**
 * Register the conversation projection row (a brand-new chat has no messages
 * yet — without the row the next sidebar projection would drop the chat) and
 * broadcast a REDACTED conversation_updated summary so every live window
 * refreshes its grouping. Shared by the legacy and strict set paths; the
 * caller decides whether a failure is fatal.
 */
async function publishWorkspaceAssignment(
  conversationId: string,
  record: WorkspaceRecord
): Promise<void> {
  await new AIChatConversationModule().ensureConversationProjection(
    conversationId,
    record?.workspaceKey ?? null
  );
  sharedWorkspaceEventRouter.broadcastSummary({
    conversationId,
    workspaceKey: record?.workspaceKey ?? null,
    runtimeStatus: "idle",
    attention: "none",
    unread: false,
    lastActivityAt: new Date().toISOString(),
    reason: "conversation_updated",
  });
}

export function registerAIWorkspaceIpcHandlers(_win: BrowserWindow): void {
  // Workspace choosing is intentionally NOT AI-gated: picking/listing a
  // local folder and its DB records involves no hosted-AI call, and users
  // may point the workspace at their own AI host. The AI file tools that
  // operate inside the workspace stay gated at their own IPC handlers.
  // All handlers are Zod-validated via registerValidatedHandler, which
  // emits the {status,msg,data} envelope and converts thrown errors to
  // {status:false,msg}. The renderer reads result.status / result.data.

  registerValidatedHandler(AI_WORKSPACE_SET, workspaceSetRequestSchema, async (payload) => {
    const module = new WorkspaceModule();
    // A payload carrying `expectedWorkspaceKey` is the sidebar's project `+`:
    // the Module then refuses a vanished/replaced folder or a changed
    // canonical target (stable `project_folder_*` code, nothing written).
    const strict = payload.expectedWorkspaceKey !== undefined;
    const record = await module.setWorkspace(
      {
        conversationId: payload.conversationId,
        rootPath: payload.rootPath,
        label: payload.label ?? null,
      },
      strict ? { expectedWorkspaceKey: payload.expectedWorkspaceKey } : {}
    );
    // BUGFIX 2026-11-02 (left menu never shows the new chat's workspace
    // folder): workspace assignment must reach the live sidebar. Ensure the
    // conversation projection row exists first (a brand-new chat has no
    // messages yet — without the row the next sidebar projection would drop
    // the chat entirely), then broadcast a REDACTED conversation_updated
    // summary so every live window refreshes its grouping. Failures here
    // are a display hint — never fail the binding itself — EXCEPT for a
    // strict project binding (TODO-02): without the projection row the chat
    // would vanish from the next refresh while its binding survives, so the
    // binding is rolled back and the set fails.
    try {
      await publishWorkspaceAssignment(payload.conversationId, record);
    } catch (err) {
      if (strict) {
        await module.removeBindingById(record.id).catch((rollbackErr: unknown) => {
          console.warn(
            "[ai-workspace-ipc] strict binding rollback failed:",
            rollbackErr
          );
        });
        throw new Error(
          `project_chat_binding_failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
      console.warn(
        "[ai-workspace-ipc] sidebar assignment broadcast failed:",
        err
      );
    }
    return record;
  });

  registerValidatedHandler(AI_WORKSPACE_GET, conversationIdSchema, async (payload) => {
    const module = new WorkspaceModule();
    return await module.getActiveWorkspace(payload.conversationId);
  });

  registerValidatedHandler(AI_WORKSPACE_APPROVE, byIdInputSchema, async (payload) => {
    const module = new WorkspaceModule();
    return await module.approveWorkspace(payload.id);
  });

  registerValidatedHandler(AI_WORKSPACE_REVOKE, byIdInputSchema, async (payload) => {
    const module = new WorkspaceModule();
    return await module.revokeWorkspace(payload.id);
  });

  registerValidatedHandler(AI_WORKSPACE_LIST, conversationIdSchema, async (payload) => {
    const module = new WorkspaceModule();
    return await module.listWorkspaces(payload.conversationId);
  });

  // Folder picker dialog. Local OS dialog — no AI enablement needed.
  registerValidatedHandler(DIALOG_PICK_FOLDER, noInputSchema, async () => {
    const dialogService = await getNativeDialogService();
    const result = await dialogService.showOpenDialog({
      properties: ["openDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    return result.filePaths[0];
  });
}
