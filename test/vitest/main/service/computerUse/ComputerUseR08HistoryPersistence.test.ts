// test/vitest/main/service/computerUse/ComputerUseR08HistoryPersistence.test.ts
//
// Audit R08 (CU-SESSION-07, CU-PERM-08, CU-DEBUG-05/08): persistence must be
// bound to the active profile and session generation.
// - History is stored in the ACTIVE profile database (USERSDBPATH), never the
//   application-level userData directory that would replace the live SQLite
//   singleton; a session's later writes stay bound to the profile it started
//   under and are never written into another user's database.
// - Lifecycle updates are serialized per session and monotonic in generation;
//   a terminal status (STOPPED/FAILED/INTERRUPTED) can never be lost to an
//   in-flight write or a duplicate Stop.
// - Startup reconciliation only interrupts sessions left by a PREVIOUS
//   process; a session started in this one is never marked INTERRUPTED.
// - Free-text redaction covers the common credential and identifier forms,
//   not only a selected few.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createComputerUseHistory,
  resolveComputerUseHistoryDbPath,
  sanitizeHistoryText,
  toSessionRecord,
  type ComputerUseHistoryStore,
} from "@/service/computerUse/ComputerUseHistory";
import type { ComputerUseSessionRecord } from "@/model/ComputerUseHistory.model";
import type { ComputerUseSessionSummary } from "@/entityTypes/computerUseTypes";

const SESSION_A = "cus_00000000-0000-4000-8000-000000000001";
const SESSION_B = "cus_00000000-0000-4000-8000-000000000002";

function summary(sessionId: string, overrides: Partial<ComputerUseSessionSummary> = {}): ComputerUseSessionSummary {
  return {
    sessionId,
    state: "READY",
    generation: 1,
    plannerMode: "local_only",
    groundingModelRuntimeId: null,
    targetWindow: { windowId: "win-1", title: "Book1 - Excel", processName: "EXCEL.EXE", processId: 4321, bounds: { x: 0, y: 0, width: 1920, height: 1040 } },
    stopHotkey: "Ctrl+Alt+Shift+S",
    startedAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  } as ComputerUseSessionSummary;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A store whose read-modify-write can be paused to expose interleavings. */
function slowStore(options: { gate?: Deferred<void> } = {}): ComputerUseHistoryStore & {
  sessions: Map<string, ComputerUseSessionRecord>;
  writes: string[];
} {
  const sessions = new Map<string, ComputerUseSessionRecord>();
  const writes: string[] = [];
  let reads = 0;
  return {
    sessions,
    writes,
    upsertSession: async (record): ReturnType<ComputerUseHistoryStore["upsertSession"]> => {
      writes.push(`${record.sessionId}:${record.state}:g${record.generation}`);
      sessions.set(record.sessionId, record);
    },
    insertAction: async (): ReturnType<ComputerUseHistoryStore["insertAction"]> => undefined,
    listUnresolvedSessions: async (): ReturnType<ComputerUseHistoryStore["listUnresolvedSessions"]> => {
      reads += 1;
      // Pause the SECOND read so the first write's continuation can be observed.
      if (reads === 2 && options.gate) {
        await options.gate.promise;
      }
      return [...sessions.values()].filter(
        (s) => !["STOPPED", "FAILED", "INTERRUPTED"].includes(s.state)
      );
    },
  };
}

describe("R08: history follows the active profile database", () => {
  it("resolves the store path from the active USERSDBPATH, never from userData", () => {
    expect(
      resolveComputerUseHistoryDbPath({ activeDbPath: "/users/alice/data/aifetchly.db", userDataPath: "/appdata/userData" })
    ).toBe("/users/alice/data/aifetchly.db");
    // Without an active profile path the model's documented test fallback
    // applies (empty path); the application-level directory is never used.
    expect(resolveComputerUseHistoryDbPath({ activeDbPath: null, userDataPath: "/appdata/userData" })).toBe("");
    expect(resolveComputerUseHistoryDbPath({ activeDbPath: "  ", userDataPath: "/appdata/userData" })).toBe("");
  });

  it("the IPC composition never builds the history model from app.getPath(\"userData\")", () => {
    const source = readFileSync(
      join(process.cwd(), "src", "main-process", "communication", "index.ts"),
      "utf8"
    );
    expect(source).not.toMatch(/new ComputerUseHistoryModel\(\s*app\.getPath\("userData"\)/);
    expect(source).toMatch(/resolveComputerUseHistoryDbPath\(/);
    expect(source).toMatch(/USERSDBPATH/);
  });

  it("a session's writes stay bound to the profile it started under", async () => {
    const store = slowStore();
    const errors: string[] = [];
    let activeProfile = "/users/alice/data/aifetchly.db";
    const history = createComputerUseHistory({
      store,
      activeProfileId: () => activeProfile,
      onError: (operation) => errors.push(operation),
    });
    await history.sessionStarted(summary(SESSION_A), null);
    expect(store.writes).toEqual([`${SESSION_A}:READY:g1`]);

    // The user switches profiles mid-session: nothing more is written for the
    // old session into the newly active (other user's) database.
    activeProfile = "/users/bob/data/aifetchly.db";
    await history.sessionChanged(summary(SESSION_A, { state: "STOPPED", updatedAt: 2_000 }), "user_request");
    await history.actionCompleted(
      SESSION_A,
      { actionId: "act-1", generation: 1, dispatchedAt: 1, outcome: "succeeded" },
      { actionKind: "click" },
      "within_task"
    );
    expect(store.writes).toEqual([`${SESSION_A}:READY:g1`]);
    expect(errors).toEqual(["profile_changed", "profile_changed"]);
  });
});

describe("R08: serialized, monotonic lifecycle updates", () => {
  it("the reproduced defect: an in-flight pause write cannot overwrite a completed Stop", async () => {
    const gate = deferred<void>();
    const store = slowStore({ gate });
    const history = createComputerUseHistory({ store });
    await history.sessionStarted(summary(SESSION_A), null);

    // 1st sessionChanged (PAUSED) is in flight and paused inside its read.
    const pausing = history.sessionChanged(summary(SESSION_A, { state: "PAUSED", generation: 2, updatedAt: 1_500 }));
    // Stop arrives while the pause write is still pending.
    const stopping = history.sessionChanged(summary(SESSION_A, { state: "STOPPED", generation: 3, updatedAt: 2_000 }), "user_request");
    // Let the interleaving that used to lose the terminal status happen.
    await new Promise((resolve) => setTimeout(resolve, 0));
    gate.resolve();
    await Promise.all([pausing, stopping]);

    expect(store.sessions.get(SESSION_A)).toMatchObject({
      state: "STOPPED",
      generation: 3,
      stopReason: "user_request",
      stoppedAtMs: 2_000,
    });
  });

  it("a terminal status is never lost to a late non-terminal update, a stale generation, or a duplicate Stop", async () => {
    const store = slowStore();
    const history = createComputerUseHistory({ store });
    await history.sessionStarted(summary(SESSION_A), null);
    await history.sessionChanged(summary(SESSION_A, { state: "STOPPED", generation: 3, updatedAt: 2_000 }), "user_request");

    // A late READY continuation from before the Stop must not revive the row.
    await history.sessionChanged(summary(SESSION_A, { state: "READY", generation: 4, updatedAt: 2_100 }));
    // A stale-generation update is ignored.
    await history.sessionChanged(summary(SESSION_A, { state: "PAUSED", generation: 2, updatedAt: 2_200 }), "focus_change");
    // A duplicate Stop keeps the first stop reason and timestamp.
    await history.sessionChanged(summary(SESSION_A, { state: "STOPPED", generation: 4, updatedAt: 9_999 }), "lifecycle_stop");

    expect(store.sessions.get(SESSION_A)).toMatchObject({
      state: "STOPPED",
      generation: 3,
      stopReason: "user_request",
      stoppedAtMs: 2_000,
    });
  });

  it("version identity from the lease is kept through later state changes", async () => {
    const store = slowStore();
    const history = createComputerUseHistory({ store });
    await history.sessionStarted(summary(SESSION_A), {
      modelRuntimeId: "grounding-model-gui-actor-2b-int4",
      modelVersion: "0.9.0",
      runtimeId: "grounding-onnxruntime",
      runtimeVersion: "1.2.0",
    });
    await history.sessionChanged(summary(SESSION_A, { state: "PAUSED", generation: 2 }), "user_request");
    expect(store.sessions.get(SESSION_A)).toMatchObject({ modelVersion: "0.9.0", runtimeVersion: "1.2.0", state: "PAUSED" });
  });
});

describe("R08: startup reconciliation only interrupts sessions of a previous process", () => {
  function seededStore(rows: ComputerUseSessionRecord[]): ComputerUseHistoryStore & {
    sessions: Map<string, ComputerUseSessionRecord>;
  } {
    const sessions = new Map<string, ComputerUseSessionRecord>(rows.map((row) => [row.sessionId, row]));
    return {
      sessions,
      upsertSession: async (record): ReturnType<ComputerUseHistoryStore["upsertSession"]> => {
        sessions.set(record.sessionId, record);
      },
      insertAction: async (): ReturnType<ComputerUseHistoryStore["insertAction"]> => undefined,
      listUnresolvedSessions: async (): ReturnType<ComputerUseHistoryStore["listUnresolvedSessions"]> =>
        [...sessions.values()].filter((s) => !["STOPPED", "FAILED", "INTERRUPTED"].includes(s.state)),
    };
  }

  it("a session started by THIS process is never marked INTERRUPTED by the restart sweep", async () => {
    // A row left live by the previous process (started before this boot).
    const stale = toSessionRecord(summary(SESSION_B, { startedAt: 100, updatedAt: 100 }));
    const store = seededStore([stale]);
    const history = createComputerUseHistory({ store, now: () => 9_000 });
    // The user starts a new session before the sweep gets to run.
    await history.sessionStarted(summary(SESSION_A, { startedAt: 9_500 }), null);

    const interrupted = await history.reconcileAfterRestart();
    expect(interrupted.map((s) => s.sessionId)).toEqual([SESSION_B]);
    expect(store.sessions.get(SESSION_B)).toMatchObject({ state: "INTERRUPTED", stopReason: "app_restart", stoppedAtMs: 9_000 });
    expect(store.sessions.get(SESSION_A)).toMatchObject({ state: "READY" });
  });

  it("a sweep is idempotent and never replays or touches actions", async () => {
    const stale = toSessionRecord(summary(SESSION_B, { startedAt: 100 }));
    const store = seededStore([stale]);
    const inserts: string[] = [];
    store.insertAction = async (record) : Promise<void> => {
      inserts.push(record.actionId);
    };
    const history = createComputerUseHistory({ store, now: () => 9_000 });
    expect((await history.reconcileAfterRestart()).length).toBe(1);
    expect((await history.reconcileAfterRestart()).length).toBe(0);
    expect(inserts).toEqual([]);
  });
});

describe("R08: free-text redaction covers the common credential and identifier forms", () => {
  it("redacts bearer tokens, JWTs, key ids, URL credentials, long digit runs, emails and control characters", () => {
    const redacted = sanitizeHistoryText(
      [
        "Authorization: Bearer abc123.def456.ghi789",
        "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
        "AKIAIOSFODNN7EXAMPLE",
        "https://alice:Hunter2@mail.example.com/inbox",
        "card 4111 1111 1111 1111",
        "from robert.zhang@example.com - Outlook",
      ].join(" | "),
      600
    );
    expect(redacted).not.toContain("abc123.def456.ghi789");
    expect(redacted).not.toContain("sk-proj-");
    expect(redacted).not.toContain("AKIAIOSFODNN7EXAMPLE");
    expect(redacted).not.toContain("Hunter2");
    expect(redacted).not.toContain("4111");
    expect(redacted).not.toContain("robert.zhang@example.com");
    expect(redacted).toContain("[redacted]");
  });

  it("keeps ordinary titles and sheet names readable", () => {
    expect(sanitizeHistoryText("客户名单.xlsx - Excel", 200)).toBe("客户名单.xlsx - Excel");
    expect(sanitizeHistoryText("Sheet1 row 12 of 200", 200)).toBe("Sheet1 row 12 of 200");
    expect(sanitizeHistoryText("Booking 2026-12-10 09:30", 200)).toBe("Booking 2026-12-10 09:30");
  });
});
