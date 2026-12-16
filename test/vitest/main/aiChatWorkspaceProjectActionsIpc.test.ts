import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = path.join(os.tmpdir(), "aifetchly-project-actions-ipc");
const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
const tokenValues = new Map<string, string>();
const openDirectoryMock = vi.hoisted(() => vi.fn());
const titleCancelMock = vi.hoisted(() => vi.fn());

vi.mock("electron", () => ({
  ipcMain: {
    handle: (
      channel: string,
      fn: (...args: unknown[]) => Promise<unknown>
    ): void => {
      handlers.set(channel, fn);
    },
    on: (channel: string, fn: (...args: unknown[]) => unknown): void => {
      handlers.set(channel, fn as never);
    },
  },
  app: { getPath: (): string => tmpDir, getName: (): string => "aiFetchly" },
  BrowserWindow: { getAllWindows: (): unknown[] => [] },
  safeStorage: {
    isEncryptionAvailable: (): boolean => false,
    encryptString: (s: string): Buffer => Buffer.from(s, "utf8"),
    decryptString: (b: Buffer): string => b.toString("utf8"),
  },
  shell: { openPath: vi.fn().mockResolvedValue("") },
}));

vi.mock("@/modules/token", () => ({
  Token: class {
    getValue(key: string): string {
      return tokenValues.get(key) ?? "";
    }
    setValue(key: string, value: string): void {
      tokenValues.set(key, value);
    }
  },
}));

// The opener is unit-tested on its own (openDirectoryInExplorer.test.ts); the
// handler tests assert the contract AROUND it (key → resolved path → result).
vi.mock("@/utils/openDirectoryInExplorer", () => ({
  openDirectoryInExplorer: openDirectoryMock,
}));

// Heavy runtime collaborators are stubbed so the handler graph stays hermetic.
vi.mock("@/main-process/communication/ai-chat-v2-ipc", () => ({
  getQueryEngine: (): { getConversationRuntimeStatus: () => string } => ({
    getConversationRuntimeStatus: (): string => "idle",
  }),
  getQueueService: (): {
    list(): Promise<never[]>;
    notifyExternalTurnTerminal(): Promise<undefined>;
  } => ({
    list: async (): Promise<never[]> => [],
    notifyExternalTurnTerminal: async (): Promise<undefined> => undefined,
  }),
  canUseChat: (): { ok: boolean; message: string } => ({ ok: true, message: "" }),
  parseMetadata: (raw: string): string => raw,
  serializeHistoryTimestamp: (d: Date): string => d.toISOString(),
  validateAndStageGeneratedImageFields: (
    _files: unknown,
    request: unknown
  ): { ok: boolean; request: unknown } => ({
    ok: true,
    request,
  }),
}));

vi.mock("@/service/aiChatWorkspaceRuntime", () => ({
  scheduledAwareLiveRuntime: (lookup: unknown): unknown => lookup,
  setQueueTurnDispatcher: vi.fn(),
  setRunOwnerResumeRouter: vi.fn(),
  sharedWorkspaceEventRouter: {
    register: vi.fn(),
    select: vi.fn(() => 0),
    clearSelection: vi.fn(),
    broadcastSummary: vi.fn(),
    broadcastTitleUpdate: vi.fn(),
  },
  getSharedAIChatTitleService: (): {
    cancelConversation: typeof titleCancelMock;
    notifyInteractiveTurnCompleted: ReturnType<typeof vi.fn>;
  } => ({
    cancelConversation: titleCancelMock,
    notifyInteractiveTurnCompleted: vi.fn(),
  }),
}));

vi.mock("@/service/aiChatSharedScheduler", () => ({
  getSharedExecutionScheduler: (): Record<string, never> => ({}),
}));

vi.mock("@/service/AIChatConversationTurnCoordinator", () => ({
  AIChatConversationTurnCoordinator: {
    getInstance: (): Record<string, never> => ({}),
  },
}));

vi.mock("@/service/AIChatCoordinator", () => ({
  AIChatCoordinator: class {
    getLiveRuntime(): null {
      return null;
    }
    setSelectedConversation(): void {}
    markReadLive(): void {}
    ownsConversation(): boolean {
      return false;
    }
    async cancelRun(): Promise<{ cancelled: boolean }> {
      return { cancelled: false };
    }
    async dispatchQueuedTurn(): Promise<void> {}
    async resumeRun(): Promise<void> {}
  },
}));

import { SqliteDb } from "@/config/SqliteDb";
import { USERSDBPATH } from "@/config/usersetting";
import {
  AI_CHAT_WORKSPACE_DELETE_PROJECT,
  AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
} from "@/config/channellist";
import { registerAiChatWorkspaceProjectActionsIpcHandlers } from "@/main-process/communication/ai-chat-workspace-project-actions-ipc";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { WorkspaceModel } from "@/model/Workspace.model";
import { AIChatRunModel } from "@/model/AIChatRun.model";
import { aiChatQueueCounters } from "@/service/AIChatQueueCounters";
import type { CommonMessage } from "@/entityTypes/commonType";
import type {
  DeleteProjectResponse,
  OpenProjectFolderResponse,
} from "@/entityTypes/aiChatWorkspaceTypes";

type OpenResult = CommonMessage<OpenProjectFolderResponse>;
type DeleteResult = CommonMessage<DeleteProjectResponse>;

let projectDir = "";
let sentinelPath = "";

async function invoke<T>(channel: string, payload: unknown): Promise<T> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error(`handler not registered: ${channel}`);
  return (await handler({ sender: { id: 1 } }, payload)) as T;
}

async function resetDb(): Promise<void> {
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  for (const file of fs.readdirSync(tmpDir)) {
    if (file.startsWith("scraper.db")) {
      try {
        fs.unlinkSync(path.join(tmpDir, file));
      } catch {
        // ignore locked leftovers
      }
    }
  }
  (SqliteDb as unknown as { instance: unknown }).instance = null;
  (SqliteDb as unknown as { currentDbPath: string | null }).currentDbPath = null;
  (SqliteDb as unknown as { initPromise: unknown }).initPromise = null;
  tokenValues.set(USERSDBPATH, tmpDir);
  SqliteDb.getInstance(tmpDir);
}

async function seedConversation(
  conversationId: string,
  workspaceKey: string,
  rootPath: string
): Promise<void> {
  await new AIChatConversationModule().ensureConversationProjection(
    conversationId,
    workspaceKey
  );
  await new WorkspaceModel(tmpDir).upsert({
    conversationId,
    rootPath,
    label: null,
    approvalState: "approved",
    workspaceKey,
    canonicalRootPath: rootPath,
  });
}

async function projectionExists(conversationId: string): Promise<boolean> {
  const row = await new AIChatConversationModule().getConversationProjection(
    conversationId
  );
  return row !== null;
}

function actionCount(action: string, outcome: string): number {
  return (
    aiChatQueueCounters.snapshot()[
      `ai_chat_workspace_action_total{action="${action}",capability="workspace",outcome="${outcome}"}`
    ] ?? 0
  );
}

beforeEach(async () => {
  await resetDb();
  projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "aifetchly-proj-"));
  sentinelPath = path.join(projectDir, "SENTINEL.md");
  fs.writeFileSync(sentinelPath, "user code lives here\n");
  openDirectoryMock.mockReset();
  titleCancelMock.mockReset();
  registerAiChatWorkspaceProjectActionsIpcHandlers();
});

afterEach(() => {
  fs.rmSync(projectDir, { recursive: true, force: true });
});

describe("AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER (FR-04, AC-05)", () => {
  it("resolves the canonical path from the key and opens exactly that folder", async () => {
    await seedConversation("v2-a", "ws_a", projectDir);
    openDirectoryMock.mockResolvedValue({ ok: true });

    const res = await invoke<OpenResult>(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, {
      workspaceKey: "ws_a",
    });
    expect(res.status).toBe(true);
    expect(res.data).toEqual({ opened: true, workspaceKey: "ws_a" });
    expect(openDirectoryMock).toHaveBeenCalledTimes(1);
    expect(openDirectoryMock).toHaveBeenCalledWith(projectDir);
    expect(actionCount("project_open_folder", "opened")).toBe(1);
  });

  it("denies with a stable code when the folder is gone from disk", async () => {
    await seedConversation("v2-a", "ws_a", projectDir);
    openDirectoryMock.mockResolvedValue({
      ok: false,
      code: "not_found",
      message: "Project folder not found on disk.",
    });

    const res = await invoke<OpenResult>(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, {
      workspaceKey: "ws_a",
    });
    expect(res.status).toBe(false);
    expect(res.msg).toBe("project_folder_not_found");
    expect(actionCount("project_open_folder", "not_found")).toBe(1);
  });

  it("denies an unknown key without calling the opener", async () => {
    const res = await invoke<OpenResult>(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, {
      workspaceKey: "ws_unknown",
    });
    expect(res.status).toBe(false);
    expect(res.msg).toBe("project_folder_unavailable");
    expect(openDirectoryMock).not.toHaveBeenCalled();
  });

  it("rejects payloads carrying a raw path or an invalid key (Zod strict)", async () => {
    for (const payload of [
      { workspaceKey: "ws_a", rootPath: "/etc" },
      { workspaceKey: "../x" },
      { workspaceKey: "" },
      undefined,
    ]) {
      const res = await invoke<OpenResult>(
        AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
        payload
      );
      expect(res.status).toBe(false);
      expect(res.msg).toBe("Invalid open-project-folder request");
    }
    expect(openDirectoryMock).not.toHaveBeenCalled();
  });
});

describe("AI_CHAT_WORKSPACE_DELETE_PROJECT (FR-06, AC-09/AC-10)", () => {
  it("deletes exactly the project's conversations and NOTHING on disk", async () => {
    await seedConversation("v2-a1", "ws_a", projectDir);
    await seedConversation("v2-a2", "ws_a", projectDir);
    await seedConversation("v2-b1", "ws_b", "/tmp/other-project");
    await new AIChatConversationModule().ensureConversationProjection(
      "v2-u1",
      null
    );

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(res.data?.deleted).toBe(true);
    expect(res.data?.workspaceKey).toBe("ws_a");
    expect([...(res.data?.deletedConversationIds ?? [])].sort()).toEqual([
      "v2-a1",
      "v2-a2",
    ]);
    expect(res.data?.deletedCount).toBe(2);

    // DB rows: members gone (projection + binding), everyone else untouched.
    expect(await projectionExists("v2-a1")).toBe(false);
    expect(await projectionExists("v2-a2")).toBe(false);
    expect(await new WorkspaceModel(tmpDir).listByConversation("v2-a1")).toEqual([]);
    expect(await projectionExists("v2-b1")).toBe(true);
    expect(await projectionExists("v2-u1")).toBe(true);

    // Pending title work was cancelled for every deleted conversation.
    expect(titleCancelMock).toHaveBeenCalledWith("v2-a1");
    expect(titleCancelMock).toHaveBeenCalledWith("v2-a2");
    expect(titleCancelMock).not.toHaveBeenCalledWith("v2-b1");

    // DISK SAFETY (anti-goal): the folder and its files are untouched.
    expect(fs.existsSync(projectDir)).toBe(true);
    expect(fs.readFileSync(sentinelPath, "utf8")).toBe("user code lives here\n");
    expect(actionCount("project_delete", "deleted")).toBe(1);
  });

  it("never touches a conversation that moved to another project", async () => {
    await seedConversation("v2-moved", "ws_a", projectDir);
    await new WorkspaceModel(tmpDir).upsert({
      conversationId: "v2-moved",
      rootPath: "/tmp/project-b",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_b",
      canonicalRootPath: "/tmp/project-b",
    });

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(res.data?.deletedConversationIds).toEqual([]);
    expect(await projectionExists("v2-moved")).toBe(true);
  });

  it("succeeds even when the project folder no longer exists on disk", async () => {
    await seedConversation("v2-a1", "ws_a", path.join(projectDir, "gone"));
    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(res.data?.deletedCount).toBe(1);
    expect(await projectionExists("v2-a1")).toBe(false);
  });

  it("aborts atomically when ANY conversation is busy — zero deletions", async () => {
    await seedConversation("v2-c1", "ws_a", projectDir);
    await seedConversation("v2-c2", "ws_a", projectDir);
    await seedConversation("v2-c3", "ws_a", projectDir);
    // A non-terminal durable run envelope makes c2 busy (durable run active).
    await new AIChatRunModel(tmpDir).createRun({
      conversationId: "v2-c2",
      owner: "interactive",
    });

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(false);
    expect(res.msg.startsWith("project_delete_busy")).toBe(true);
    expect(res.msg).toContain("durable run active");
    expect(await projectionExists("v2-c1")).toBe(true);
    expect(await projectionExists("v2-c2")).toBe(true);
    expect(await projectionExists("v2-c3")).toBe(true);
    expect(titleCancelMock).not.toHaveBeenCalled();
    expect(actionCount("project_delete", "denied_busy")).toBe(1);
  });

  it("requires confirm: true and a valid key", async () => {
    for (const payload of [
      { workspaceKey: "ws_a" },
      { workspaceKey: "ws_a", confirm: false },
      { workspaceKey: "ws_a", confirm: "true" },
      { workspaceKey: "bad key!", confirm: true },
    ]) {
      const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, payload);
      expect(res.status).toBe(false);
      expect(res.msg).toBe("Invalid delete-project request");
    }
    expect(titleCancelMock).not.toHaveBeenCalled();
  });
});
