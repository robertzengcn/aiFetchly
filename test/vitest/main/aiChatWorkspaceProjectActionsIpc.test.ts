import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = path.join(os.tmpdir(), "aifetchly-project-actions-ipc");
const handlers = new Map<string, (...args: unknown[]) => Promise<unknown>>();
const tokenValues = new Map<string, string>();
const openDirectoryMock = vi.hoisted(() => vi.fn());
const titleCancelMock = vi.hoisted(() => vi.fn());
/** TODO-05: controllable queue lookup so a case can land mid-deletion. */
const queueListMock = vi.hoisted(() => vi.fn());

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

// TODO-06 disk-containment: the plugin artifact service resolves Electron's
// userData path through require("electron"), which vitest cannot provide —
// point it at this harness's app-data directory (the same dir app.getPath
// returns above) so the owned-copy removal can be observed in isolation.
vi.mock("@/service/SkillEnvironmentManager", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getElectronUserDataPath: (): string => tmpDir };
});

// Heavy runtime collaborators are stubbed so the handler graph stays hermetic.
vi.mock("@/main-process/communication/ai-chat-v2-ipc", () => ({
  getQueryEngine: (): { getConversationRuntimeStatus: () => string } => ({
    getConversationRuntimeStatus: (): string => "idle",
  }),
  getQueueService: (): {
    list(conversationId: string): Promise<never[]>;
    notifyExternalTurnTerminal(): Promise<undefined>;
  } => ({
    list: (conversationId: string): Promise<never[]> => queueListMock(conversationId),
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
import { isConversationFenced } from "@/service/ConversationDeletionFence";
import {
  AI_CHAT_WORKSPACE_DELETE_PROJECT,
  AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER,
} from "@/config/channellist";
import { registerAiChatWorkspaceProjectActionsIpcHandlers } from "@/main-process/communication/ai-chat-workspace-project-actions-ipc";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { PluginFileArtifactModule } from "@/modules/PluginFileArtifactModule";
import { resolvePluginArtifactScopeId } from "@/service/PluginFileArtifactService";
import { getElectronUserDataPath } from "@/service/SkillEnvironmentManager";
import { WorkspaceModel } from "@/model/Workspace.model";
import { AIChatRunModel } from "@/model/AIChatRun.model";
import { aiChatQueueCounters } from "@/service/AIChatQueueCounters";
import type { CommonMessage } from "@/entityTypes/commonType";
import type {
  ClearConversationReport,
  DeleteProjectFailureProgress,
  DeleteProjectResponse,
  OpenProjectFolderResponse,
} from "@/entityTypes/aiChatWorkspaceTypes";

type OpenResult = CommonMessage<OpenProjectFolderResponse>;
type DeleteResult = CommonMessage<DeleteProjectResponse>;
type DeleteFailure = CommonMessage<DeleteProjectFailureProgress>;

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
  queueListMock.mockReset();
  queueListMock.mockResolvedValue([]);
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
    // Design §9: one bounded `failed` outcome for every terminal open failure.
    expect(actionCount("project_open_folder", "failed")).toBe(1);
  });

  it("counts an opener exception as a terminal failure too (TODO-08)", async () => {
    await seedConversation("v2-a", "ws_a", projectDir);
    openDirectoryMock.mockRejectedValue(new Error("exploded"));
    const before = actionCount("project_open_folder", "failed");

    const res = await invoke<OpenResult>(AI_CHAT_WORKSPACE_OPEN_PROJECT_FOLDER, {
      workspaceKey: "ws_a",
    });
    expect(res.status).toBe(false);
    expect(actionCount("project_open_folder", "failed")).toBe(before + 1);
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

/**
 * Sidebar project actions TODO-05 — authoritative membership and busy check.
 *
 * The handler used to snapshot membership, check each member asynchronously
 * and then run an unguarded delete loop: a checked chat could become active
 * before its turn, a chat moved to another project could still be deleted
 * from the stale snapshot, a chat that joined could survive a "successful"
 * deletion, and the dialog's confirmed count could differ from what was
 * destroyed. Membership is now confirmed against the renderer's snapshot,
 * re-read before every destructive step, busy state is verified with an
 * active-status query (never a newest-10 window) and an incomplete lookup is
 * a retriable denial; run admission is fenced for the whole loop.
 */
describe("AI_CHAT_WORKSPACE_DELETE_PROJECT — authoritative membership + busy check (TODO-05)", () => {
  it("refuses when the confirmed membership no longer matches and deletes nothing", async () => {
    await seedConversation("v2-a1", "ws_a", projectDir);
    await seedConversation("v2-a2", "ws_a", projectDir);
    await seedConversation("v2-a3", "ws_a", projectDir);

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
      // The user confirmed a set of two — a third chat joined since.
      expectedConversationIds: ["v2-a1", "v2-a2"],
    });
    expect(res.status).toBe(false);
    expect(res.msg).toBe("project_delete_membership_changed: 3");
    expect(await projectionExists("v2-a1")).toBe(true);
    expect(await projectionExists("v2-a3")).toBe(true);
    expect(titleCancelMock).not.toHaveBeenCalled();
    expect(actionCount("project_delete", "membership_changed")).toBe(1);
  });

  it("refuses when a confirmed chat left the project, even though the count would match", async () => {
    await seedConversation("v2-a1", "ws_a", projectDir);
    await seedConversation("v2-a2", "ws_a", projectDir);

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
      expectedConversationIds: ["v2-a1", "v2-gone"],
    });
    expect(res.status).toBe(false);
    expect(res.msg.startsWith("project_delete_membership_changed")).toBe(true);
    expect(await projectionExists("v2-a2")).toBe(true);
  });

  it("deletes exactly the confirmed membership when it still matches (order-insensitive)", async () => {
    await seedConversation("v2-a1", "ws_a", projectDir);
    await seedConversation("v2-a2", "ws_a", projectDir);
    await seedConversation("v2-b1", "ws_b", "/tmp/other");

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
      expectedConversationIds: ["v2-a2", "v2-a1"],
    });
    expect(res.status).toBe(true);
    expect([...res.data!.deletedConversationIds].sort()).toEqual(["v2-a1", "v2-a2"]);
    expect(res.data!.movedConversationIds).toEqual([]);
    expect(res.data!.joinedConversationIds).toEqual([]);
    expect(await projectionExists("v2-b1")).toBe(true);
  });

  it("stops before a member that became active AFTER its preflight and reports the verified progress", async () => {
    await seedConversation("v2-c1", "ws_a", projectDir);
    await seedConversation("v2-c2", "ws_a", projectDir);
    await seedConversation("v2-c3", "ws_a", projectDir);
    // The loop walks the members in the Module's order; target the LAST one.
    const order = await new AIChatConversationModule().listConversationIdsByWorkspaceKey(
      "ws_a"
    );
    const lateBusy = order[order.length - 1];
    // Preflight = 3 lookups; the 4th is the first member's re-check inside
    // the delete loop. A run starts on the LAST member right then — it
    // already passed the preflight, so only the before-delete re-check and
    // the admission fence stand between it and deletion under a live writer.
    const runModel = new AIChatRunModel(tmpDir);
    let lookups = 0;
    queueListMock.mockImplementation(async (): Promise<never[]> => {
      lookups += 1;
      if (lookups === 4) {
        await runModel.createRun({ conversationId: lateBusy, owner: "interactive" });
      }
      return [];
    });

    const deniedBusyBefore = actionCount("project_delete", "denied_busy");
    const res = await invoke<DeleteFailure>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(false);
    expect(res.msg).toContain("project_delete_busy");
    expect(res.msg).toContain("durable run active");
    expect(res.data?.deletedConversationIds).toEqual(order.slice(0, -1));
    expect(res.data?.failedConversationId).toBe(lateBusy);
    // The busy member is intact; every member before it was removed.
    expect(await projectionExists(lateBusy)).toBe(true);
    for (const deleted of order.slice(0, -1)) {
      expect(await projectionExists(deleted)).toBe(false);
    }
    expect(titleCancelMock).not.toHaveBeenCalledWith(lateBusy);
    expect(actionCount("project_delete", "denied_busy")).toBe(deniedBusyBefore + 1);
  });

  it("skips and reports a member that moved to another project during the loop", async () => {
    await seedConversation("v2-m1", "ws_a", projectDir);
    await seedConversation("v2-m2", "ws_a", projectDir);
    await seedConversation("v2-m3", "ws_a", projectDir);
    // The loop walks the Module's order; move the LAST member right after
    // the first member's re-check, so it still sits in the stale snapshot.
    const order = await new AIChatConversationModule().listConversationIdsByWorkspaceKey(
      "ws_a"
    );
    const moved = order[order.length - 1];
    let lookups = 0;
    queueListMock.mockImplementation(async (): Promise<never[]> => {
      lookups += 1;
      if (lookups === 4) {
        await new WorkspaceModel(tmpDir).upsert({
          conversationId: moved,
          rootPath: "/tmp/project-b",
          label: null,
          approvalState: "approved",
          workspaceKey: "ws_b",
          canonicalRootPath: "/tmp/project-b",
        });
      }
      return [];
    });

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(res.data?.deletedConversationIds).toEqual(order.slice(0, -1));
    expect(res.data?.movedConversationIds).toEqual([moved]);
    expect(res.data?.deletedCount).toBe(2);
    expect(await projectionExists(moved)).toBe(true);
    expect(titleCancelMock).not.toHaveBeenCalledWith(moved);
    expect(
      (await new WorkspaceModel(tmpDir).listByConversation(moved))[0].approvalState
    ).toBe("approved");
  });

  it("keeps and reports a chat that joined the project during the loop", async () => {
    await seedConversation("v2-j1", "ws_a", projectDir);
    let lookups = 0;
    queueListMock.mockImplementation(async (): Promise<never[]> => {
      lookups += 1;
      if (lookups === 2) await seedConversation("v2-j9", "ws_a", projectDir);
      return [];
    });

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(res.data?.deletedConversationIds).toEqual(["v2-j1"]);
    expect(res.data?.joinedConversationIds).toEqual(["v2-j9"]);
    expect(await projectionExists("v2-j9")).toBe(true);
  });

  it("denies with a retriable code when the busy check cannot be completed", async () => {
    await seedConversation("v2-u1", "ws_a", projectDir);
    queueListMock.mockRejectedValue(new Error("database is locked"));

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(false);
    expect(res.msg.startsWith("project_delete_unverifiable")).toBe(true);
    expect(res.msg).toContain("queue list unavailable");
    expect(await projectionExists("v2-u1")).toBe(true);
    expect(titleCancelMock).not.toHaveBeenCalled();
    expect(actionCount("project_delete", "denied_unverifiable")).toBe(1);
  });

  it("denies for an active envelope that sits behind more than ten terminal rows", async () => {
    await seedConversation("v2-old", "ws_a", projectDir);
    const runModel = new AIChatRunModel(tmpDir);
    // The ACTIVE envelope is the OLDEST row; eleven newer rows are terminal.
    const active = await runModel.createRun({ conversationId: "v2-old", owner: "interactive" });
    for (let i = 0; i < 11; i += 1) {
      const terminal = await runModel.createRun({ conversationId: "v2-old", owner: "interactive" });
      await runModel.transition(terminal.runId, "completed", ["queued", "running"]);
    }

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(false);
    expect(res.msg).toContain("durable run active");
    expect(await projectionExists("v2-old")).toBe(true);
    expect((await runModel.getByRunId(active.runId))?.status).toBe("queued");
  });

  it("labels a queued turn as queued in the denial", async () => {
    await seedConversation("v2-q1", "ws_a", projectDir);
    queueListMock.mockResolvedValue([{ status: "queued" }] as never[]);

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(false);
    expect(res.msg).toBe("project_delete_busy: queued (queued execution)");
    expect(await projectionExists("v2-q1")).toBe(true);
  });

  it("fences every member for the whole loop and releases them afterwards", async () => {
    await seedConversation("v2-f1", "ws_a", projectDir);
    await seedConversation("v2-f2", "ws_a", projectDir);
    const seenFenced: boolean[] = [];
    queueListMock.mockImplementation(async (): Promise<never[]> => {
      seenFenced.push(
        isConversationFenced("v2-f1") && isConversationFenced("v2-f2")
      );
      return [];
    });

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    // Preflight lookups happen BEFORE the fence is installed (nothing is
    // being destroyed yet); every lookup from the delete loop on is fenced.
    expect(seenFenced.slice(0, 2)).toEqual([false, false]);
    expect(seenFenced.slice(2).every(Boolean)).toBe(true);
    expect(isConversationFenced("v2-f1")).toBe(false);
    expect(isConversationFenced("v2-f2")).toBe(false);
  });

  it("releases the fence and reports the exact progress when a member's delete throws", async () => {
    await seedConversation("v2-f1", "ws_a", projectDir);
    await seedConversation("v2-f2", "ws_a", projectDir);
    const order = await new AIChatConversationModule().listConversationIdsByWorkspaceKey(
      "ws_a"
    );
    const failing = order[1];
    const realDelete = AIChatConversationModule.prototype.deleteConversation;
    const spy = vi
      .spyOn(AIChatConversationModule.prototype, "deleteConversation")
      .mockImplementation(async function mockDelete(
        this: AIChatConversationModule,
        conversationId: string
      ): Promise<ClearConversationReport> {
        if (conversationId === failing) throw new Error("disk I/O error");
        return realDelete.call(this, conversationId);
      });
    try {
      const res = await invoke<DeleteFailure>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
        workspaceKey: "ws_a",
        confirm: true,
      });
      expect(res.status).toBe(false);
      expect(res.msg).toContain("project_delete_failed");
      expect(res.data?.deletedConversationIds).toEqual([order[0]]);
      expect(res.data?.failedConversationId).toBe(failing);
      expect(await projectionExists(order[0])).toBe(false);
      expect(await projectionExists(failing)).toBe(true);
      // Nobody stays fenced once the deletion stopped.
      expect(isConversationFenced(order[0])).toBe(false);
      expect(isConversationFenced(failing)).toBe(false);
      expect(actionCount("project_delete", "failed")).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

/**
 * Sidebar project actions TODO-06 — recoverable failures and disk containment.
 *
 * Best-effort conversation-scoped cleanup (session memory, compact records,
 * artifacts, plugin file artifact copies) used to fail silently behind a
 * clean success. It is now counted on the response. On disk, the project
 * folder, its `.aifetchly/` folder and portable workspace files must survive;
 * the ONLY copies the cascade may remove are plugin-owned artifact copies
 * under Electron app data — and that removal must stay contained there even
 * when the project folder itself lives under app data (design §4.3).
 */
describe("AI_CHAT_WORKSPACE_DELETE_PROJECT — recoverable failures + disk containment (TODO-06)", () => {
  function seedPluginArtifact(id: string, conversationId: string): string {
    // The userData path and the scope are resolved the way the production
    // service resolves them (mocked app data; no user id in this harness).
    const dir = path.join(
      getElectronUserDataPath(),
      "plugin-artifacts",
      resolvePluginArtifactScopeId(),
      "artifacts",
      id
    );
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "metadata.json"),
      JSON.stringify({ id, conversationId, format: "csv" })
    );
    fs.writeFileSync(path.join(dir, "payload.csv"), "name\nalice\n");
    return dir;
  }

  it("reports best-effort cleanup failures instead of a silently clean success", async () => {
    await seedConversation("v2-w1", "ws_a", projectDir);
    await seedConversation("v2-w2", "ws_a", projectDir);
    const spy = vi
      .spyOn(PluginFileArtifactModule.prototype, "removeForConversation")
      .mockRejectedValue(new Error("artifact directory busy"));

    try {
      const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
        workspaceKey: "ws_a",
        confirm: true,
      });
      expect(res.status).toBe(true);
      expect(res.data?.deletedCount).toBe(2);
      // One failed cleanup step per deleted chat — reported, never fatal.
      expect(res.data?.cleanupFailureCount).toBe(2);
      expect(await projectionExists("v2-w1")).toBe(false);
      expect(await projectionExists("v2-w2")).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the project directory, its .aifetchly/ folder and portable workspace files", async () => {
    const dotDir = path.join(projectDir, ".aifetchly");
    fs.mkdirSync(dotDir, { recursive: true });
    const portable = path.join(dotDir, "portable-workspace.json");
    fs.writeFileSync(portable, '{"memory":"user authored"}\n');
    const notes = path.join(projectDir, "NOTES.md");
    fs.writeFileSync(notes, "user notes\n");
    await seedConversation("v2-a1", "ws_a", projectDir);

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    expect(fs.existsSync(projectDir)).toBe(true);
    expect(fs.readFileSync(sentinelPath, "utf8")).toBe("user code lives here\n");
    expect(fs.readFileSync(notes, "utf8")).toBe("user notes\n");
    expect(fs.readFileSync(portable, "utf8")).toBe('{"memory":"user authored"}\n');
  });

  it("removes only the conversation's plugin-owned artifact copy, contained under app data, even when the project lives under app data", async () => {
    // tmpDir IS the mocked Electron userData path in this harness.
    const appDataProject = path.join(tmpDir, "projects", "client-site");
    fs.mkdirSync(appDataProject, { recursive: true });
    const sentinel = path.join(appDataProject, "SENTINEL.md");
    fs.writeFileSync(sentinel, "user code lives here\n");
    const dotDir = path.join(appDataProject, ".aifetchly");
    fs.mkdirSync(dotDir, { recursive: true });
    const portable = path.join(dotDir, "portable-workspace.json");
    fs.writeFileSync(portable, "{}\n");
    const owned = seedPluginArtifact("art-owned", "v2-a1");
    const foreign = seedPluginArtifact("art-foreign", "v2-b1");
    await seedConversation("v2-a1", "ws_a", appDataProject);

    const res = await invoke<DeleteResult>(AI_CHAT_WORKSPACE_DELETE_PROJECT, {
      workspaceKey: "ws_a",
      confirm: true,
    });
    expect(res.status).toBe(true);
    // Plugin-owned copy for the deleted chat: gone. Nobody else's: kept.
    expect(fs.existsSync(owned)).toBe(false);
    expect(fs.existsSync(foreign)).toBe(true);
    // The project folder — which sits INSIDE app data — is untouched.
    expect(fs.readFileSync(sentinel, "utf8")).toBe("user code lives here\n");
    expect(fs.readFileSync(portable, "utf8")).toBe("{}\n");
    expect(fs.existsSync(path.join(appDataProject, ".aifetchly"))).toBe(true);
  });
});
