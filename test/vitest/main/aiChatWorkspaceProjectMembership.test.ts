import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = path.join(os.tmpdir(), "aifetchly-project-membership");
const tokenValues = new Map<string, string>();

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

import { SqliteDb } from "@/config/SqliteDb";
import { USERSDBPATH } from "@/config/usersetting";
import { AIChatConversationModule } from "@/modules/AIChatConversationModule";
import { AIChatConversationModel } from "@/model/AIChatConversation.model";
import { WorkspaceModel } from "@/model/Workspace.model";
import { WorkspaceModule } from "@/modules/WorkspaceModule";
import type { WorkspaceApprovalState } from "@/entityTypes/workspaceTypes";

interface SeedOptions {
  readonly rootPath?: string;
  readonly canonicalRootPath?: string | null;
  readonly approvalState?: WorkspaceApprovalState;
  readonly archived?: boolean;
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

/** Project a conversation and bind it to `workspaceKey` (newest binding wins). */
async function seedConversation(
  conversationId: string,
  workspaceKey: string,
  options: SeedOptions = {}
): Promise<void> {
  await new AIChatConversationModule().ensureConversationProjection(
    conversationId,
    workspaceKey
  );
  await new WorkspaceModel(tmpDir).upsert({
    conversationId,
    rootPath: options.rootPath ?? path.join(tmpDir, "projects", workspaceKey),
    label: null,
    approvalState: options.approvalState ?? "approved",
    workspaceKey,
    canonicalRootPath:
      options.canonicalRootPath === undefined
        ? path.join(tmpDir, "projects", workspaceKey)
        : options.canonicalRootPath,
  });
  if (options.archived) {
    await new AIChatConversationModel(tmpDir).repository.update(
      { conversationId },
      { archivedAt: new Date() }
    );
  }
}

beforeEach(async () => {
  await resetDb();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("WorkspaceModel.findCanonicalPathByWorkspaceKey (FR-04.2)", () => {
  it("resolves a key with bindings and returns null for an unknown key", async () => {
    await seedConversation("v2-a", "ws_a", { canonicalRootPath: "/tmp/canonical-a" });

    const model = new WorkspaceModel(tmpDir);
    expect(await model.findCanonicalPathByWorkspaceKey("ws_a")).toBe(
      "/tmp/canonical-a"
    );
    // A non-existent key resolves to nothing.
    expect(await model.findCanonicalPathByWorkspaceKey("ws_missing")).toBeNull();
  });

  it("lets the newest binding win on a same-second tie (id DESC)", async () => {
    const model = new WorkspaceModel(tmpDir);
    await model.upsert({
      conversationId: "v2-older",
      rootPath: "/tmp/older",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_tie",
      canonicalRootPath: "/tmp/canonical-older",
    });
    await model.upsert({
      conversationId: "v2-newer",
      rootPath: "/tmp/newer",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_tie",
      canonicalRootPath: "/tmp/canonical-newer",
    });
    // Both rows share a second-precision createdAt — the later insert wins.
    expect(await model.findCanonicalPathByWorkspaceKey("ws_tie")).toBe(
      "/tmp/canonical-newer"
    );
  });

  it("prefers a canonical root over the raw pick path", async () => {
    const model = new WorkspaceModel(tmpDir);
    await model.upsert({
      conversationId: "v2-canonical",
      rootPath: "/tmp/picked-canonical",
      label: null,
      approvalState: "revoked",
      workspaceKey: "ws_raw",
      canonicalRootPath: "/tmp/canonical",
    });
    await model.upsert({
      conversationId: "v2-raw",
      rootPath: "/tmp/picked-raw",
      label: null,
      approvalState: "pending",
      workspaceKey: "ws_raw",
      canonicalRootPath: null,
    });
    expect(await model.findCanonicalPathByWorkspaceKey("ws_raw")).toBe(
      "/tmp/canonical"
    );
  });

  it("falls back to the newest non-revoked row's pick path when no canonical root exists", async () => {
    const model = new WorkspaceModel(tmpDir);
    await model.upsert({
      conversationId: "v2-y",
      rootPath: "/tmp/picked-active",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_nocan",
      canonicalRootPath: null,
    });
    await model.upsert({
      conversationId: "v2-x",
      rootPath: "/tmp/picked-revoked",
      label: null,
      approvalState: "revoked",
      workspaceKey: "ws_nocan",
      canonicalRootPath: null,
    });
    expect(await model.findCanonicalPathByWorkspaceKey("ws_nocan")).toBe(
      "/tmp/picked-active"
    );
  });
});

describe("WorkspaceModule.resolveCanonicalPathByWorkspaceKey", () => {
  it("delegates to the model and returns null for an unknown key", async () => {
    await seedConversation("v2-a", "ws_a", { canonicalRootPath: "/tmp/canonical-a" });
    const module = new WorkspaceModule();
    expect(await module.resolveCanonicalPathByWorkspaceKey("ws_a")).toBe(
      "/tmp/canonical-a"
    );
    expect(await module.resolveCanonicalPathByWorkspaceKey("ws_none")).toBeNull();
  });
});

describe("AIChatConversationModule.listConversationIdsByWorkspaceKey (FR-06.3)", () => {
  it("lists exactly the project's non-archived conversations", async () => {
    await seedConversation("v2-a1", "ws_a");
    await seedConversation("v2-a2", "ws_a");
    await seedConversation("v2-b1", "ws_b");
    await seedConversation("v2-archived", "ws_a", { archived: true });
    await new AIChatConversationModule().ensureConversationProjection(
      "v2-unassigned",
      null
    );

    const ids = await new AIChatConversationModule().listConversationIdsByWorkspaceKey(
      "ws_a"
    );
    expect(ids.sort()).toEqual(["v2-a1", "v2-a2"]);
  });

  it("excludes a conversation that moved to another project (newest binding wins)", async () => {
    await seedConversation("v2-moved", "ws_a");
    // A later binding for the same conversation switches it to project B.
    await new WorkspaceModel(tmpDir).upsert({
      conversationId: "v2-moved",
      rootPath: "/tmp/project-b",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_b",
      canonicalRootPath: "/tmp/project-b",
    });

    const module = new AIChatConversationModule();
    expect(await module.listConversationIdsByWorkspaceKey("ws_a")).toEqual([]);
    expect(await module.listConversationIdsByWorkspaceKey("ws_b")).toEqual([
      "v2-moved",
    ]);
  });

  it("uses the same effective-membership rule as getWorkspaceSidebar", async () => {
    await seedConversation("v2-a1", "ws_a");
    await seedConversation("v2-moved", "ws_a");
    await new WorkspaceModel(tmpDir).upsert({
      conversationId: "v2-moved",
      rootPath: "/tmp/project-b",
      label: null,
      approvalState: "approved",
      workspaceKey: "ws_b",
      canonicalRootPath: "/tmp/project-b",
    });

    const module = new AIChatConversationModule();
    const sidebar = await module.getWorkspaceSidebar();
    const projected = new Map(
      sidebar.workspaces.map((group) => [
        group.workspaceKey,
        group.conversations.map((c) => c.conversationId),
      ])
    );
    for (const key of ["ws_a", "ws_b"]) {
      const members = await module.listConversationIdsByWorkspaceKey(key);
      expect(members.slice().sort()).toEqual(
        (projected.get(key) ?? []).slice().sort()
      );
    }
  });
});
