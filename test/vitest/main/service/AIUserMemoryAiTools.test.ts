"use strict";
import { describe, expect, it, beforeEach, vi } from "vitest";
import { SqliteDb } from "@/config/SqliteDb";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";

/**
 * One fresh DB directory per test. The better-sqlite3 file can stay locked by
 * the previous DataSource on Windows, so deleting a shared file between tests
 * is unreliable — a unique directory is deterministic.
 */
let runSeq = 0;
let currentDbDir = "";
const parentDir = path.join(os.tmpdir(), "aifetchly-user-mem-ai-tools");

beforeEach(() => {
  runSeq += 1;
  currentDbDir = path.join(parentDir, `run-${process.pid}-${runSeq}`);
  fs.mkdirSync(currentDbDir, { recursive: true });
  (SqliteDb as unknown as { instance: unknown }).instance = null;
  (SqliteDb as unknown as { currentDbPath: string | null }).currentDbPath =
    null;
  (SqliteDb as unknown as { initPromise: unknown }).initPromise = null;
  process.env.AIFETCHLY_TEST_DBPATH = currentDbDir;
});

vi.mock("@/modules/token", () => ({
  Token: class {
    getValue(): string {
      return process.env.AIFETCHLY_TEST_DBPATH ?? "";
    }
  },
}));

import { AIUserMemoryAiTools } from "@/service/AIUserMemoryAiTools";
import { AIUserMemoryModule } from "@/modules/AIUserMemoryModule";

const context = { conversationId: "conv-remember-1", toolCallId: "call-1" };

function tools(): AIUserMemoryAiTools {
  return new AIUserMemoryAiTools();
}

/**
 * Constructing a module instantiates the BaseDb -> SqliteDb singleton, which
 * `SqliteDb.ensureInitialized()` requires to already exist.
 */
async function ensureDb(): Promise<void> {
  new AIUserMemoryModule();
  await SqliteDb.ensureInitialized();
}

describe("AIUserMemoryAiTools", () => {
  it("creates a memory attributed to the current conversation", async () => {
    await ensureDb();
    const svc = tools();
    const result = await svc.saveMemory(
      {
        title: "Article publishing rules",
        content:
          "After an article is published, record it to a file and never publish a duplicate.",
        type: "workflow",
      },
      context
    );
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.action).toBe("created");
    expect(result.memory.memoryId).toMatch(/^mem-/);
    expect(result.memory.type).toBe("workflow");

    const stored = await new AIUserMemoryModule().getMemory(
      result.memory.memoryId
    );
    expect(stored?.sourceKind).toBe("chat_v2");
    expect(stored?.sourceConversationId).toBe("conv-remember-1");
  });

  it("updates instead of duplicating when the same title is saved again", async () => {
    await ensureDb();
    const svc = tools();
    const first = await svc.saveMemory(
      { title: "Article publishing rules", content: "v1" },
      context
    );
    expect(first.success).toBe(true);
    if (!first.success) return;
    expect(first.action).toBe("created");

    const second = await svc.saveMemory(
      {
        title: "  article publishing rules  ",
        content: "v2 - also never publish duplicates",
      },
      context
    );
    expect(second.success).toBe(true);
    if (!second.success) return;
    expect(second.action).toBe("updated");
    expect(second.matchedExistingByTitle).toBe(true);
    expect(second.memory.memoryId).toBe(first.memory.memoryId);
    expect(second.memory.content).toContain("never publish duplicates");

    const active = await new AIUserMemoryModule().listMemories({
      status: "active",
    });
    expect(active).toHaveLength(1);
  });

  it("creates a second memory when title dedupe is disabled", async () => {
    await ensureDb();
    const svc = tools();
    await svc.saveMemory({ title: "Rules", content: "a" }, context);
    const second = await svc.saveMemory(
      { title: "Rules", content: "b", update_if_same_title: false },
      context
    );
    expect(second.success).toBe(true);
    if (!second.success) return;
    expect(second.action).toBe("created");
    const active = await new AIUserMemoryModule().listMemories({
      status: "active",
    });
    expect(active).toHaveLength(2);
  });

  it("updates by explicit memory_id and reports NOT_FOUND for unknown ids", async () => {
    await ensureDb();
    const svc = tools();
    const created = await svc.saveMemory(
      { title: "Tone", content: "concise", type: "preference" },
      context
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    const updated = await svc.saveMemory(
      {
        memory_id: created.memory.memoryId,
        title: "Tone",
        content: "very concise",
      },
      context
    );
    expect(updated.success).toBe(true);
    if (!updated.success) return;
    expect(updated.action).toBe("updated");
    expect(updated.memory.content).toBe("very concise");

    const missing = await svc.saveMemory(
      { memory_id: "mem-does-not-exist", title: "x", content: "y" },
      context
    );
    expect(missing).toMatchObject({ success: false, code: "NOT_FOUND" });
  });

  it("rejects invalid input", async () => {
    await ensureDb();
    const svc = tools();
    expect(
      await svc.saveMemory({ title: "", content: "x" }, context)
    ).toMatchObject({ success: false, code: "INVALID_INPUT" });
    expect(
      await svc.saveMemory(
        { title: "t", content: "x", type: "garbage" },
        context
      )
    ).toMatchObject({ success: false, code: "INVALID_INPUT" });
    expect(await svc.listMemories({ limit: 999 })).toMatchObject({
      success: false,
      code: "INVALID_INPUT",
    });
    expect(await svc.deleteMemory({})).toMatchObject({
      success: false,
      code: "INVALID_INPUT",
    });
  });

  it("lists active memories by default, hides archived, and filters by query", async () => {
    await ensureDb();
    const svc = tools();
    const mod = new AIUserMemoryModule();
    const a = await svc.saveMemory(
      { title: "Publishing rules", content: "no duplicate articles" },
      context
    );
    await svc.saveMemory(
      { title: "Reply tone", content: "short replies", type: "preference" },
      context
    );
    expect(a.success).toBe(true);
    if (!a.success) return;
    await mod.archiveMemory(a.memory.memoryId);

    const byDefault = await svc.listMemories({});
    expect(byDefault.success).toBe(true);
    if (!byDefault.success) return;
    expect(byDefault.memories.map((m) => m.title)).toEqual(["Reply tone"]);

    const archived = await svc.listMemories({ status: "archived" });
    expect(archived.success).toBe(true);
    if (!archived.success) return;
    expect(archived.memories.map((m) => m.title)).toEqual([
      "Publishing rules",
    ]);

    // The archived "Publishing rules" memory must not resurface via query.
    const queried = await svc.listMemories({ query: "duplicate" });
    expect(queried.success).toBe(true);
    if (!queried.success) return;
    expect(queried.memories).toHaveLength(0);
  });

  it("delete archives (soft delete) and reports NOT_FOUND for unknown ids", async () => {
    await ensureDb();
    const svc = tools();
    const mod = new AIUserMemoryModule();
    const created = await svc.saveMemory(
      { title: "Old rule", content: "obsolete" },
      context
    );
    expect(created.success).toBe(true);
    if (!created.success) return;

    const removed = await svc.deleteMemory({
      memory_id: created.memory.memoryId,
    });
    expect(removed).toMatchObject({
      success: true,
      action: "archived",
      memoryId: created.memory.memoryId,
    });
    const stored = await mod.getMemory(created.memory.memoryId);
    expect(stored?.status).toBe("archived");

    expect(await svc.deleteMemory({ memory_id: "mem-nope" })).toMatchObject({
      success: false,
      code: "NOT_FOUND",
    });
  });
});
