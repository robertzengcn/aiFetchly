import { AIChatConversationEntity } from "@/entity/AIChatConversation.entity";
import { sqliteEntityTransaction } from "@/model/sqliteEntityTransaction";
import { isProjectBeingDeleted, reserveConversationWrite } from "@/service/ConversationDeletionFence";
import { BaseDb } from "@/model/Basedb";
import { WorkspaceEntity } from "@/entity/Workspace.entity";
import { Repository } from "typeorm";
import {
  WorkspaceRecord,
  WorkspaceApprovalState,
  WorkspaceSummary,
} from "@/entityTypes/workspaceTypes";

export class WorkspaceModel extends BaseDb {
  public repository: Repository<WorkspaceEntity>;

  constructor(dbpath: string) {
    super(dbpath);
    this.repository = this.sqliteDb.connection.getRepository(WorkspaceEntity);
  }

  /**
   * Create a new workspace record.
   * Does NOT accept an id field — the database auto-assigns it on insert.
   *
   * `workspaceKey` / `canonicalRootPath` are the resolved stable identity
   * persisted with the row (bugfix 2026-11-02: resolved by the CALLING
   * module at bind time, so bindings created mid-session group immediately
   * instead of waiting for the once-per-process backfill). Undefined stays
   * null — identical to the legacy pre-backfill shape.
   */
  async upsert(input: {
    conversationId: string;
    rootPath: string;
    label: string | null;
    approvalState: WorkspaceApprovalState;
    workspaceKey?: string | null;
    canonicalRootPath?: string | null;
  }): Promise<WorkspaceRecord> {
    const release = reserveConversationWrite(input.conversationId);
    if (!release || (input.workspaceKey && isProjectBeingDeleted(input.workspaceKey))) {
      release?.();
      throw new Error("project_folder_changed");
    }
    try {
      const entity = this.repository.create({
        conversationId: input.conversationId,
        rootPath: input.rootPath,
        label: input.label,
        approvalState: input.approvalState,
        workspaceKey: input.workspaceKey ?? null,
        canonicalRootPath: input.canonicalRootPath ?? null,
      });
      const saved = await this.repository.save(entity);
      return this.toRecord(saved);
    } finally {
      release();
    }
  }

  async bindProjectConversation(input: {
    conversationId: string;
    rootPath: string;
    label: string | null;
    canonicalRootPath: string;
    workspaceKey: string;
    inheritProjectApproval: boolean;
  }): Promise<WorkspaceRecord> {
    if (isProjectBeingDeleted(input.workspaceKey)) throw new Error("project_folder_changed");
    const source = this.sqliteDb.connection;
    const now = new Date();
    return sqliteEntityTransaction(source, (tx): WorkspaceRecord => {
      const projectRows = source.createQueryBuilder(WorkspaceEntity, "w")
        .select("w.approvalState", "approvalState")
        .where("w.workspaceKey = :key", { key: input.workspaceKey })
        .andWhere("w.conversationId <> :id", { id: input.conversationId });
      const newerBinding = source.createQueryBuilder(WorkspaceEntity, "newer")
        .select("1").where("newer.conversationId = w.conversationId")
        .andWhere("(newer.createdAt > w.createdAt OR (newer.createdAt = w.createdAt AND newer.id > w.id))");
      const approved = input.inheritProjectApproval && tx.all(projectRows
        .andWhere("w.approvalState = 'approved'")
        .andWhere(`NOT EXISTS (${newerBinding.getQuery()})`)
        .limit(1)).length > 0;
      const entity = source.getRepository(WorkspaceEntity).create({
        conversationId: input.conversationId,
        rootPath: input.rootPath,
        label: input.label,
        workspaceKey: input.workspaceKey,
        canonicalRootPath: input.canonicalRootPath,
        approvalState: approved ? "approved" : "pending",
        approvedAt: approved ? now : null,
        revokedAt: null,
        createdAt: now,
        updatedAt: now,
      });
      // The projection's unique conversation ID also prevents a strict SET
      // from overwriting an existing chat or silently appending another binding.
      const saved = tx.run(source.createQueryBuilder().insert().into(WorkspaceEntity).values(entity));
      tx.run(source.createQueryBuilder().insert().into(AIChatConversationEntity).values({
        conversationId: input.conversationId,
        workspaceKey: input.workspaceKey,
        titleSource: "placeholder",
        titleGenerationStatus: "pending",
        createdAt: now,
        updatedAt: now,
      }));
      entity.id = Number(saved.lastInsertRowid);
      return this.toRecord(entity);
    });
  }

  /**
   * Find the most recent workspace for a conversation. createdAt has
   * second-precision in SQLite, so rows created in the same second may tie —
   * id DESC is the deterministic secondary key.
   */
  async findByConversation(
    conversationId: string
  ): Promise<WorkspaceRecord | null> {
    const entity = await this.repository.findOne({
      where: { conversationId },
      order: { createdAt: "DESC", id: "DESC" },
    });
    return entity ? this.toRecord(entity) : null;
  }

  /**
   * Persisted stable workspace key for a conversation's newest binding
   * (workspace redesign §8.2). Returns null when unbound or not yet
   * backfilled — callers never guess a key from the raw path.
   */
  async findWorkspaceKeyForConversation(
    conversationId: string
  ): Promise<string | null> {
    const entity = await this.repository.findOne({
      where: { conversationId },
      order: { createdAt: "DESC", id: "DESC" },
      select: {
        id: true,
        workspaceKey: true,
      },
    });
    return entity?.workspaceKey ?? null;
  }

  /**
   * Sidebar project actions (PRD FR-04): the authoritative on-disk folder for
   * a workspace key, resolved from the DB — never from a renderer-supplied
   * path. Newest row wins (`createdAt` has second precision, so `id` breaks
   * ties).
   *
   * Design §4.1 precedence (TODO-07):
   *   1. the newest NON-REVOKED row that carries a canonical root;
   *   2. else the newest row of any approval state that carries one;
   *   3. else the NEWEST row's raw pick path — the design names the newest
   *      row, never an approval-filtered raw fallback.
   */
  async findCanonicalPathByWorkspaceKey(
    workspaceKey: string
  ): Promise<string | null> {
    const entities = await this.repository.find({
      where: { workspaceKey },
      order: { createdAt: "DESC", id: "DESC" },
    });
    if (entities.length === 0) return null;
    const eligible = entities.filter((e) => e.approvalState !== "revoked");
    const preferredCanonical =
      eligible.find((e) => e.canonicalRootPath) ??
      entities.find((e) => e.canonicalRootPath);
    if (preferredCanonical?.canonicalRootPath) {
      return preferredCanonical.canonicalRootPath;
    }
    return entities[0]?.rootPath ?? null;
  }

  async listProjectPaths(workspaceKey: string): Promise<string[]> {
    const rows = await this.repository.find({
      where: { workspaceKey },
      select: { rootPath: true, canonicalRootPath: true },
    });
    return [...new Set(rows.flatMap((row) =>
      [row.rootPath, row.canonicalRootPath].filter((value): value is string => !!value)
    ))];
  }

  /**
   * Find a workspace by its database ID.
   */
  async findById(id: number): Promise<WorkspaceRecord | null> {
    const entity = await this.repository.findOne({ where: { id } });
    return entity ? this.toRecord(entity) : null;
  }

  /**
   * Update the approval state for a workspace and set the corresponding timestamp.
   */
  async setApprovalState(
    id: number,
    state: WorkspaceApprovalState
  ): Promise<WorkspaceRecord | null> {
    const entity = await this.repository.findOne({ where: { id } });
    if (!entity) return null;
    const release = reserveConversationWrite(entity.conversationId);
    if (!release) throw new Error("project_folder_changed");
    try {
      const updated = await this.repository.update({ id }, {
        approvalState: state,
        ...(state === "approved" ? { approvedAt: new Date() } : {}),
        ...(state === "revoked" ? { revokedAt: new Date() } : {}),
      });
      return updated.affected ? await this.findById(id) : null;
    } finally {
      release();
    }
  }

  /**
   * List all workspaces for a conversation, most recent first.
   */
  async listByConversation(
    conversationId: string
  ): Promise<WorkspaceSummary[]> {
    const entities = await this.repository.find({
      where: { conversationId },
      order: { createdAt: "DESC", id: "DESC" },
    });
    return entities.map((e) => this.toSummary(e));
  }

  /**
   * Revoke every non-terminated (pending/approved) binding of the
   * conversation except `keepId`. FR-WSP-002 supersede semantics: each
   * conversation holds at most ONE approved binding, so approving the newest
   * pick retires the previous ones — a later revoke of the active binding
   * must not silently revive an older binding (and a second-level createdAt
   * tie could otherwise resurrect a stale row).
   */
  async revokeOtherActive(
    conversationId: string,
    keepId: number
  ): Promise<void> {
    const entities = await this.repository.find({
      where: { conversationId },
    });
    for (const entity of entities) {
      if (entity.id === keepId || entity.approvalState === "revoked") {
        continue;
      }
      await this.setApprovalState(entity.id, "revoked");
    }
  }

  private toRecord(e: WorkspaceEntity): WorkspaceRecord {
    return {
      id: e.id,
      conversationId: e.conversationId,
      rootPath: e.rootPath,
      label: e.label,
      approvalState: e.approvalState,
      workspaceKey: e.workspaceKey ?? null,
      createdAt: e.createdAt ? e.createdAt.toISOString() : "",
      approvedAt: e.approvedAt ? e.approvedAt.toISOString() : null,
      revokedAt: e.revokedAt ? e.revokedAt.toISOString() : null,
    };
  }

  private toSummary(e: WorkspaceEntity): WorkspaceSummary {
    return {
      id: e.id,
      conversationId: e.conversationId,
      rootPath: e.rootPath,
      label: e.label,
      approvalState: e.approvalState,
    };
  }
}
