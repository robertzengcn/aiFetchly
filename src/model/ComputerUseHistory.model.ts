import { BaseDb } from "@/model/Basedb";
import { ComputerUseSessionEntity } from "@/entity/ComputerUseSessionEntity.entity";
import { ComputerUseActionEntity } from "@/entity/ComputerUseActionEntity.entity";
import type { Repository } from "typeorm";

/** A sanitized session summary as persisted (no handles, grants or bytes). */
export interface ComputerUseSessionRecord {
  readonly sessionId: string;
  readonly targetWindowId: string;
  readonly targetWindowTitle: string | null;
  readonly targetProcessId: number | null;
  readonly plannerMode: string;
  readonly groundingModelRuntimeId: string | null;
  readonly state: string;
  readonly generation: number;
  readonly startedAtMs: number;
  readonly stoppedAtMs: number | null;
  readonly stopReason: string | null;
  readonly modelVersion: string | null;
  readonly runtimeVersion: string | null;
}

/** A sanitized action outcome as persisted (dispatch, verification, uncertainty separate). */
export interface ComputerUseActionRecord {
  readonly actionId: string;
  readonly sessionId: string;
  readonly generation: number;
  readonly actionKind: string;
  readonly actionClass: string;
  readonly outcome: string;
  readonly verification: string;
  readonly dispatchedAtMs: number | null;
  readonly errorCode: string | null;
  readonly verificationReason: string | null;
}

/**
 * Data access for sanitized Computer Use history (T08). Extends BaseDb; the
 * repositories are recreated on connection rebind. Writes never carry
 * authority: callers pass sanitized records only.
 */
export class ComputerUseHistoryModel extends BaseDb {
  public readonly sessions: Repository<ComputerUseSessionEntity>;
  public readonly actions: Repository<ComputerUseActionEntity>;

  constructor(dbpath: string) {
    super(dbpath);
    this.sessions = this.sqliteDb.connection.getRepository(ComputerUseSessionEntity);
    this.actions = this.sqliteDb.connection.getRepository(ComputerUseActionEntity);
  }

  protected onSqliteDbRebound(): void {
    (this as { sessions: Repository<ComputerUseSessionEntity> }).sessions =
      this.sqliteDb.connection.getRepository(ComputerUseSessionEntity);
    (this as { actions: Repository<ComputerUseActionEntity> }).actions =
      this.sqliteDb.connection.getRepository(ComputerUseActionEntity);
  }

  /** Insert or update the session row keyed by sessionId. */
  async upsertSession(record: ComputerUseSessionRecord): Promise<void> {
    const existing = await this.sessions.findOne({ where: { sessionId: record.sessionId } });
    const entity = existing ?? new ComputerUseSessionEntity();
    entity.sessionId = record.sessionId;
    entity.targetWindowId = record.targetWindowId;
    entity.targetWindowTitle = record.targetWindowTitle;
    entity.targetProcessId = record.targetProcessId;
    entity.plannerMode = record.plannerMode;
    entity.groundingModelRuntimeId = record.groundingModelRuntimeId;
    entity.state = record.state;
    entity.generation = record.generation;
    entity.startedAtMs = record.startedAtMs;
    entity.stoppedAtMs = record.stoppedAtMs;
    entity.stopReason = record.stopReason;
    entity.modelVersion = record.modelVersion;
    entity.runtimeVersion = record.runtimeVersion;
    await this.sessions.save(entity);
  }

  /** Idempotent: an actionId already recorded is left untouched. */
  async insertAction(record: ComputerUseActionRecord): Promise<void> {
    const existing = await this.actions.findOne({ where: { actionId: record.actionId } });
    if (existing) return;
    const entity = new ComputerUseActionEntity();
    entity.actionId = record.actionId;
    entity.sessionId = record.sessionId;
    entity.generation = record.generation;
    entity.actionKind = record.actionKind;
    entity.actionClass = record.actionClass;
    entity.outcome = record.outcome;
    entity.verification = record.verification;
    entity.dispatchedAtMs = record.dispatchedAtMs;
    entity.errorCode = record.errorCode;
    entity.verificationReason = record.verificationReason;
    await this.actions.save(entity);
  }

  /** Audit R08: one session row whatever its state; null when it does not exist. */
  async findSession(sessionId: string): Promise<ComputerUseSessionRecord | null> {
    const row = await this.sessions.findOne({ where: { sessionId } });
    return row ? toSessionRecord(row) : null;
  }

  /** Sessions that were live when the process went away (never STOPPED/FAILED/INTERRUPTED). */
  async listUnresolvedSessions(): Promise<ComputerUseSessionRecord[]> {
    const rows = await this.sessions
      .createQueryBuilder("s")
      .where("s.state NOT IN (:...terminal)", { terminal: ["STOPPED", "FAILED", "INTERRUPTED"] })
      .orderBy("s.startedAtMs", "DESC")
      .getMany();
    return rows.map(toSessionRecord);
  }

  async listRecentSessions(limit = 50): Promise<ComputerUseSessionRecord[]> {
    const rows = await this.sessions.find({ order: { startedAtMs: "DESC" }, take: limit });
    return rows.map(toSessionRecord);
  }

  async listActionsForSession(sessionId: string, limit = 500): Promise<ComputerUseActionRecord[]> {
    const rows = await this.actions.find({ where: { sessionId }, order: { id: "ASC" }, take: limit });
    return rows.map((row) => ({
      actionId: row.actionId,
      sessionId: row.sessionId,
      generation: row.generation,
      actionKind: row.actionKind,
      actionClass: row.actionClass,
      outcome: row.outcome,
      verification: row.verification,
      dispatchedAtMs: row.dispatchedAtMs,
      errorCode: row.errorCode,
      verificationReason: row.verificationReason,
    }));
  }
}

function toSessionRecord(row: ComputerUseSessionEntity): ComputerUseSessionRecord {
  return {
    sessionId: row.sessionId,
    targetWindowId: row.targetWindowId,
    targetWindowTitle: row.targetWindowTitle ?? null,
    targetProcessId: row.targetProcessId ?? null,
    plannerMode: row.plannerMode,
    groundingModelRuntimeId: row.groundingModelRuntimeId ?? null,
    state: row.state,
    generation: row.generation,
    startedAtMs: Number(row.startedAtMs ?? 0),
    stoppedAtMs: row.stoppedAtMs === null || row.stoppedAtMs === undefined ? null : Number(row.stoppedAtMs),
    stopReason: row.stopReason ?? null,
    modelVersion: row.modelVersion ?? null,
    runtimeVersion: row.runtimeVersion ?? null,
  };
}
