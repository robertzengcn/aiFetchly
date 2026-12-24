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

  /**
   * Design §4.1 precedence (TODO-07): the newest NON-REVOKED row with a
   * canonical root; else the newest row of any state with a canonical root;
   * else the NEWEST row's raw pick path. The previous lookup preferred the
   * newest canonical root even when its binding was revoked, and fell back
   * to the newest non-revoked raw path instead of the newest row's.
   */
  async function seedBinding(
    conversationId: string,
    workspaceKey: string,
    options: {
      rootPath: string;
      canonicalRootPath: string | null;
      approvalState: WorkspaceApprovalState;
    }
  ): Promise<void> {
    await new WorkspaceModel(tmpDir).upsert({
      conversationId,
      label: null,
      workspaceKey,
      ...options,
    });
  }

  it("prefers the newest NON-REVOKED canonical root over a newer revoked one", async () => {
    await seedBinding("v2-older", "ws_mixed", {
      rootPath: "/tmp/picked-older",
      canonicalRootPath: "/tmp/canonical-older",
      approvalState: "approved",
    });
    await seedBinding("v2-newer", "ws_mixed", {
      rootPath: "/tmp/picked-newer",
      canonicalRootPath: "/tmp/canonical-newer",
      approvalState: "revoked",
    });
    const model = new WorkspaceModel(tmpDir);
    expect(await model.findCanonicalPathByWorkspaceKey("ws_mixed")).toBe(
      "/tmp/canonical-older"
    );
  });

  it("falls back to the newest canonical root of ANY state when no eligible row has one", async () => {
    await seedBinding("v2-older", "ws_allrevoked", {
      rootPath: "/tmp/picked-older",
      canonicalRootPath: "/tmp/canonical-older",
      approvalState: "revoked",
    });
    await seedBinding("v2-newer", "ws_allrevoked", {
      rootPath: "/tmp/picked-newer",
      canonicalRootPath: "/tmp/canonical-newer",
      approvalState: "revoked",
    });
    const model = new WorkspaceModel(tmpDir);
    expect(await model.findCanonicalPathByWorkspaceKey("ws_allrevoked")).toBe(
      "/tmp/canonical-newer"
    );
  });

  it("falls back to the NEWEST row's pick path when no canonical root exists (design §4.1)", async () => {
    await seedBinding("v2-older", "ws_nocan", {
      rootPath: "/tmp/picked-older",
      canonicalRootPath: null,
      approvalState: "approved",
    });
    await seedBinding("v2-newer", "ws_nocan", {
      rootPath: "/tmp/picked-newer",
      canonicalRootPath: null,
      approvalState: "revoked",
    });
    const model = new WorkspaceModel(tmpDir);
    // The newest row wins even though it is revoked — the design specifies
    // "newest row's rootPath", never an approval-filtered raw fallback.
    expect(await model.findCanonicalPathByWorkspaceKey("ws_nocan")).toBe(
      "/tmp/picked-newer"
    );
  });

  it("resolves raw-only legacy rows (pre-backfill) to the newest pick path", async () => {
    await seedBinding("v2-legacy-1", "ws_legacy", {
      rootPath: "/tmp/picked-1",
      canonicalRootPath: null,
      approvalState: "approved",
    });
    await seedBinding("v2-legacy-2", "ws_legacy", {
      rootPath: "/tmp/picked-2",
      canonicalRootPath: null,
      approvalState: "pending",
    });
    const model = new WorkspaceModel(tmpDir);
    expect(await model.findCanonicalPathByWorkspaceKey("ws_legacy")).toBe(
      "/tmp/picked-2"
    );
  });

  it("an eligible canonical root beats a newer eligible raw path", async () => {
    await seedBinding("v2-canonical", "ws_pref", {
      rootPath: "/tmp/picked-canonical",
      canonicalRootPath: "/tmp/canonical",
      approvalState: "pending",
    });
    await seedBinding("v2-raw", "ws_pref", {
      rootPath: "/tmp/picked-raw",
      canonicalRootPath: null,
      approvalState: "approved",
    });
    const model = new WorkspaceModel(tmpDir);
    expect(await model.findCanonicalPathByWorkspaceKey("ws_pref")).toBe(
      "/tmp/canonical"
    );
  });

  it("returns null for a key with no rows", async () => {
    const model = new WorkspaceModel(tmpDir);
    expect(await model.findCanonicalPathByWorkspaceKey("ws_absent")).toBeNull();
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
