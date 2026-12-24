// T08: the history model persists sanitized session/action rows through the
// app's TypeORM stack (temporary SQLite), is idempotent on action ids, lists
// unresolved sessions for restart reconciliation, and excludes authority.
import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { ComputerUseHistoryModel } from "@/model/ComputerUseHistory.model";
import { SqliteDb } from "@/config/SqliteDb";
import { ComputerUseActionEntity } from "@/entity/ComputerUseActionEntity.entity";
import { ComputerUseSessionEntity } from "@/entity/ComputerUseSessionEntity.entity";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import crypto from "node:crypto";

const tmpDir = path.join(os.tmpdir(), `aifetchly-cu-history-${crypto.randomUUID()}`);

function resetDbSingleton(): void {
  (SqliteDb as unknown as { instance: unknown }).instance = null;
  (SqliteDb as unknown as { currentDbPath: string | null }).currentDbPath = null;
  (SqliteDb as unknown as { initPromise: unknown }).initPromise = null;
}

beforeEach(() => {
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });
  resetDbSingleton();
  SqliteDb.getInstance(tmpDir);
});

afterEach(() => {
  resetDbSingleton();
});

const SESSION = {
  sessionId: "cus_00000000-0000-4000-8000-000000000001",
  targetWindowId: "win-1",
  targetWindowTitle: "客户名单.xlsx - Excel",
  targetProcessId: 4321,
  plannerMode: "local_only",
  groundingModelRuntimeId: null as string | null,
  state: "READY",
  generation: 1,
  startedAtMs: 1_000,
  stoppedAtMs: null as number | null,
  stopReason: null as string | null,
  modelVersion: null as string | null,
  runtimeVersion: null as string | null,
};

describe("ComputerUseHistoryModel", () => {
  it("round-trips a session row and updates it in place by sessionId", async () => {
    const model = new ComputerUseHistoryModel(tmpDir);
    await model.upsertSession(SESSION);
    await model.upsertSession({ ...SESSION, state: "STOPPED", generation: 2, stoppedAtMs: 2_000, stopReason: "user_request" });
    const rows = await model.listRecentSessions();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sessionId: SESSION.sessionId, state: "STOPPED", generation: 2, stoppedAtMs: 2_000, stopReason: "user_request" });
    // The stored title is the sanitized, bounded text; nothing else about the window.
    const entity = await SqliteDb.getInstance(tmpDir).connection.getRepository(ComputerUseSessionEntity).findOneBy({ sessionId: SESSION.sessionId });
    expect(Object.keys(entity ?? {}).sort()).not.toContain("bounds");
  });

  it("inserts actions idempotently and lists them for the session in order", async () => {
    const model = new ComputerUseHistoryModel(tmpDir);
    const first = { actionId: "act-1", sessionId: SESSION.sessionId, generation: 1, actionKind: "click", actionClass: "within_task", outcome: "uncertain", verification: "unsatisfied", dispatchedAtMs: 1_700, errorCode: "execution_uncertain", verificationReason: "post-action state not observed" };
    await model.insertAction(first);
    await model.insertAction(first); // idempotent
    await model.insertAction({ ...first, actionId: "act-2", actionKind: "scroll", outcome: "not_dispatched", verification: "unknown", dispatchedAtMs: null, errorCode: null, verificationReason: null });
    const actions = await model.listActionsForSession(SESSION.sessionId);
    expect(actions.map((a) => a.actionId)).toEqual(["act-1", "act-2"]);
    const repo = SqliteDb.getInstance(tmpDir).connection.getRepository(ComputerUseActionEntity);
    expect(await repo.count()).toBe(2);
    // The table has no column for the request: handles/text/points cannot be stored.
    const columns = repo.metadata.columns.map((c) => c.propertyName);
    expect(columns).not.toContain("request");
    expect(columns).not.toContain("targetHandle");
  });

  it("lists only unresolved sessions for restart reconciliation", async () => {
    const model = new ComputerUseHistoryModel(tmpDir);
    await model.upsertSession(SESSION);
    await model.upsertSession({ ...SESSION, sessionId: "cus_00000000-0000-4000-8000-000000000002", state: "STOPPED" });
    await model.upsertSession({ ...SESSION, sessionId: "cus_00000000-0000-4000-8000-000000000003", state: "INTERRUPTED" });
    const unresolved = await model.listUnresolvedSessions();
    expect(unresolved.map((s) => s.sessionId)).toEqual([SESSION.sessionId]);
  });
});
