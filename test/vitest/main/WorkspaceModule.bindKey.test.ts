import { AIChatConversationEntity } from "@/entity/AIChatConversation.entity";
import { describe, expect, it, beforeEach, vi } from "vitest";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import crypto from "node:crypto";

// Per-run unique temp dir + Token/USERSDBPATH mocked so every Module
// constructed in this file resolves this run's isolated SQLite database.
const tmpDir = path.join(os.tmpdir(), `aifetchly-ws-bind-${crypto.randomUUID()}`);

vi.mock("@/modules/token", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  class Token {
    getValue(name: string) {
      void name;
      return tmpDir;
    }
    setValue() {
      // no-op in tests
    }
  }
  return { ...actual, Token };
});
vi.mock("@/config/usersetting", () => ({
  USERSDBPATH: "user_dbpath",
}));

import { SqliteDb } from "@/config/SqliteDb";
import { WorkspaceEntity } from "@/entity/Workspace.entity";
import { WorkspaceModule } from "@/modules/WorkspaceModule";
import { WorkspaceKeyService } from "@/service/WorkspaceKeyService";

/**
 * Bugfix 2026-11-02 — left menu never shows the new chat's workspace folder.
 *
 * Root cause layer 1: bindings created mid-session kept workspaceKey = null
 * (the stable key only materialized through the once-per-process workspace-key
 * backfill that runs on the FIRST bootstrap). Any workspace bound after that
 * point — the new-chat workspace pick, or a scheduled task's workspace_path —
 * could never be grouped by getWorkspaceSidebar until an app restart.
 *
 * Contract under test: WorkspaceModule.setWorkspace resolves the stable
 * WorkspaceKeyService key at bind time and persists it (+ its canonical root)
 * on the binding row. Resolution failure keeps the row null-keyed so the
 * conversation stays visible under Unassigned (design §26.3 semantics).
 */

function resetDbSingleton(): void {
  (SqliteDb as unknown as { instance: unknown }).instance = null;
  (SqliteDb as unknown as { currentDbPath: string | null }).currentDbPath =
    null;
  (SqliteDb as unknown as { initPromise: unknown }).initPromise = null;
}

async function readBindingRow(conversationId: string): Promise<
  | {
      workspaceKey: string | null;
      canonicalRootPath: string | null;
      approvalState: string;
    }
  | undefined
> {
  const entity = await SqliteDb.getInstance(tmpDir).connection
    .getRepository(WorkspaceEntity)
    .findOne({ where: { conversationId } });
  if (!entity) return undefined;
  return {
    workspaceKey: entity.workspaceKey ?? null,
    canonicalRootPath: entity.canonicalRootPath ?? null,
    approvalState: entity.approvalState,
  };
}

describe("WorkspaceModule.setWorkspace key-at-bind resolution", () => {
  beforeEach(() => {
    fs.mkdirSync(tmpDir, { recursive: true });
    resetDbSingleton();
    SqliteDb.getInstance(tmpDir);
  });

  it("persists the resolved workspaceKey and canonicalRootPath on the new binding", async () => {
    await SqliteDb.ensureInitialized();
    const dir = fs.mkdtempSync(path.join(tmpDir, "root-"));

    const record = await new WorkspaceModule().setWorkspace({
      conversationId: "v2-bind-key-1",
      rootPath: dir,
    });

    const expected = await new WorkspaceKeyService().resolve(dir);
    const row = await readBindingRow("v2-bind-key-1");
    expect(row).toBeDefined();
    // RED target: the key must be non-null immediately at bind time.
    expect(row?.workspaceKey).toBe(expected.workspaceKey);
    expect(row?.canonicalRootPath).toBe(expected.canonicalRootPath);
    expect(row?.approvalState).toBe("pending");
    // The returned record carries the key so callers (IPC broadcast) need no
    // second lookup.
    expect(record.workspaceKey).toBe(expected.workspaceKey);
  });

  it("keeps the binding row null-keyed when the path cannot be resolved", async () => {
    await SqliteDb.ensureInitialized();
    const missingDir = path.join(tmpDir, "does-not-exist");

    const record = await new WorkspaceModule().setWorkspace({
      conversationId: "v2-bind-key-2",
      rootPath: missingDir,
    });

    const row = await readBindingRow("v2-bind-key-2");
    expect(row).toBeDefined();
    // Unresolvable path → unresolved binding, still grouped as Unassigned.
    expect(row?.workspaceKey).toBeNull();
    expect(row?.canonicalRootPath).toBeNull();
    expect(record.workspaceKey).toBeNull();
  });

  it("assigns one shared key to two conversations resolving the same root", async () => {
    await SqliteDb.ensureInitialized();
    const dir = fs.mkdtempSync(path.join(tmpDir, "shared-"));

    await new WorkspaceModule().setWorkspace({
      conversationId: "v2-bind-key-3a",
      rootPath: dir,
    });
    await new WorkspaceModule().setWorkspace({
      conversationId: "v2-bind-key-3b",
      rootPath: dir,
    });

    const a = await readBindingRow("v2-bind-key-3a");
    const b = await readBindingRow("v2-bind-key-3b");
    expect(a?.workspaceKey).toBeTruthy();
    expect(b?.workspaceKey).toBe(a?.workspaceKey);
  });
});

/**
 * Sidebar project actions TODO-02 — strict project binding.
 *
 * The sidebar's `+` binds a NEW chat to the folder the user clicked. The
 * renderer only knows the folder as it was at bootstrap, so the main process
 * must refuse to complete a binding whose folder vanished, was replaced by a
 * file (realpath still succeeds), or now resolves to a different canonical
 * root — and must write NOTHING in those cases, otherwise the chat appears
 * under the project locally and falls into Other chats on the next refresh.
 * Legacy callers (no expected key) keep the tolerant null-key behavior.
 */
describe("WorkspaceModule.setWorkspace strict project binding", () => {
  beforeEach(() => {
    fs.mkdirSync(tmpDir, { recursive: true });
    resetDbSingleton();
    SqliteDb.getInstance(tmpDir);
  });

  // One conversation id per case: the SQLite file persists across tests.
  async function expectRejection(
    conversationId: string,
    promise: Promise<unknown>,
    code: string
  ): Promise<void> {
    await expect(promise).rejects.toMatchObject({
      name: "WorkspaceFolderError",
      code,
    });
    expect(await readBindingRow(conversationId)).toBeUndefined();
  }

  it("binds when the folder exists and resolves to the expected key", async () => {
    await SqliteDb.ensureInitialized();
    const dir = fs.mkdtempSync(path.join(tmpDir, "strict-ok-"));
    const expected = await new WorkspaceKeyService().resolve(dir);

    const record = await new WorkspaceModule().setWorkspace(
      { conversationId: "v2-strict-ok", rootPath: dir },
      { expectedWorkspaceKey: expected.workspaceKey }
    );

    expect(record.workspaceKey).toBe(expected.workspaceKey);
    const row = await readBindingRow("v2-strict-ok");
    expect(row?.canonicalRootPath).toBe(expected.canonicalRootPath);
    expect(row?.approvalState).toBe("pending");
  });

  it("rejects a folder removed after bootstrap and writes no binding row", async () => {
    await SqliteDb.ensureInitialized();
    await expectRejection(
      "v2-strict-gone",
      new WorkspaceModule().setWorkspace(
        { conversationId: "v2-strict-gone", rootPath: path.join(tmpDir, "gone") },
        { expectedWorkspaceKey: "ws_expected" }
      ),
      "project_folder_not_found"
    );
  });

  it("rejects a folder replaced by a file (realpath succeeds) and writes no row", async () => {
    await SqliteDb.ensureInitialized();
    const file = path.join(tmpDir, "not-a-dir");
    fs.writeFileSync(file, "replaced");
    await expectRejection(
      "v2-strict-file",
      new WorkspaceModule().setWorkspace(
        { conversationId: "v2-strict-file", rootPath: file },
        { expectedWorkspaceKey: "ws_expected" }
      ),
      "project_folder_not_directory"
    );
  });

  it("rejects when the canonical target changed and the resolved key differs", async () => {
    await SqliteDb.ensureInitialized();
    const dir = fs.mkdtempSync(path.join(tmpDir, "strict-moved-"));
    const expected = await new WorkspaceKeyService().resolve(dir);
    // Another folder the clicked project was replaced by (different key).
    const other = fs.mkdtempSync(path.join(tmpDir, "strict-other-"));
    await expectRejection(
      "v2-strict-moved",
      new WorkspaceModule().setWorkspace(
        { conversationId: "v2-strict-moved", rootPath: other },
        { expectedWorkspaceKey: expected.workspaceKey }
      ),
      "project_folder_changed"
    );
  });

  it("legacy callers without an expected key keep the tolerant null-key row", async () => {
    await SqliteDb.ensureInitialized();
    const record = await new WorkspaceModule().setWorkspace({
      conversationId: "v2-strict-legacy",
      rootPath: path.join(tmpDir, "still-gone"),
    });
    expect(record.workspaceKey).toBeNull();
    expect(await readBindingRow("v2-strict-legacy")).toBeDefined();
  });
});

describe("atomic project chat binding", () => {
  it("rolls back both rows on projection failure and commits inherited approval on retry", async () => {
    fs.mkdirSync(tmpDir, { recursive: true });
    const connection = SqliteDb.getInstance(tmpDir).connection;
    await SqliteDb.ensureInitialized();
    const dir = fs.mkdtempSync(path.join(tmpDir, "atomic-chat-"));
    const { workspaceKey } = await new WorkspaceKeyService().resolve(dir);
    const module = new WorkspaceModule();
    const project = await module.setWorkspace({ conversationId: "v2-atomic-parent", rootPath: dir });
    await module.approveWorkspace(project.id);
    const input = { conversationId: "v2-atomic-child", rootPath: dir, label: "Atomic" };
    const options = { expectedWorkspaceKey: workspaceKey, inheritProjectApproval: true };
    const projections = connection.getRepository(AIChatConversationEntity);
    await connection.query(`CREATE TRIGGER reject_project_chat BEFORE INSERT ON ai_chat_conversations
      WHEN NEW.conversationId = 'v2-atomic-child' BEGIN SELECT RAISE(ABORT, 'injected projection failure'); END`);
    try {
      await expect(module.setWorkspace(input, options)).rejects.toThrow("injected projection failure");
      expect(await readBindingRow(input.conversationId)).toBeUndefined();
      expect(await projections.findOneBy({ conversationId: input.conversationId })).toBeNull();
    } finally {
      await connection.query("DROP TRIGGER reject_project_chat");
    }
    await expect(module.setWorkspace(input, options)).resolves.toMatchObject({
      workspaceKey, approvalState: "approved", label: "Atomic",
    });
    expect(await projections.findOneBy({ conversationId: input.conversationId })).toMatchObject({ workspaceKey });
  });
});
