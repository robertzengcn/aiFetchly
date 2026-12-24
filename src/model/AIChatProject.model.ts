import { sameProjectMembership } from "@/entityTypes/aiChatWorkspaceTypes";
import { BaseDb } from "@/model/Basedb";
import { sqliteEntityTransaction } from "@/model/sqliteEntityTransaction";
import { RUN_ACTIVE_STATUSES } from "@/model/AIChatRun.model";
import { AIChatConversationEntity } from "@/entity/AIChatConversation.entity";
import { AIChatArchiveStateEntity } from "@/entity/AIChatArchiveState.entity";
import { AIChatCompactionSectionEntity } from "@/entity/AIChatCompactionSection.entity";
import { AIChatContextGenerationEntity } from "@/entity/AIChatContextGeneration.entity";
import { AIChatAttachmentEntity } from "@/entity/AIChatAttachment.entity";
import { AIChatMessageEntity } from "@/entity/AIChatMessage.entity";
import { AIChatCompactSummaryEntity } from "@/entity/AIChatCompactSummary.entity";
import { AIChatSessionMemoryEntity } from "@/entity/AIChatSessionMemory.entity";
import { AIArtifactEntity } from "@/entity/AIArtifact.entity";
import { AIChatPendingMessageEntity } from "@/entity/AIChatPendingMessage.entity";
import { AIChatRunEntity } from "@/entity/AIChatRun.entity";
import { AIToolOutputEntity } from "@/entity/AIToolOutput.entity";
import { AIToolOutputGrantEntity } from "@/entity/AIToolOutputGrant.entity";
import { AIToolOutputScopeEntity } from "@/entity/AIToolOutputScope.entity";
import { WorkspaceEntity } from "@/entity/Workspace.entity";
import type { SelectQueryBuilder } from "typeorm";

export type ProjectDeleteCommit =
  | { kind: "deleted" }
  | { kind: "changed"; count: number }
  | { kind: "busy"; owner: "queued" | "active" };

const PENDING_STATUSES = ["queued", "steering", "dispatching", "paused"];
const MEMBER_PREDICATE = "conversationId IN (SELECT value FROM json_each(:memberIds))";

export class AIChatProjectModel extends BaseDb {
  private members(workspaceKey: string): SelectQueryBuilder<AIChatConversationEntity> {
    const source = this.sqliteDb.connection;
    const binding = source.createQueryBuilder(WorkspaceEntity, "w")
      .select("w.workspaceKey")
      .where("w.conversationId = c.conversationId")
      .orderBy("w.createdAt", "DESC")
      .addOrderBy("w.id", "DESC")
      .limit(1);
    return source.createQueryBuilder(AIChatConversationEntity, "c")
      .select("c.conversationId", "conversationId")
      .where("c.archivedAt IS NULL AND substr(c.conversationId, 1, 3) = 'v2-'")
      .andWhere(`COALESCE((${binding.getQuery()}), c.workspaceKey) = :workspaceKey`, { workspaceKey })
      .orderBy("c.lastMessageAt", "DESC")
      .addOrderBy("c.id", "DESC");
  }

  async listConversationIds(workspaceKey: string): Promise<string[]> {
    const rows = await this.members(workspaceKey).getRawMany<{ conversationId: string }>();
    return rows.map((row) => row.conversationId);
  }

  /** Verify and commit in one SQLite write transaction, with no async gap. */
  async deleteProject(
    workspaceKey: string,
    expected: readonly string[]
  ): Promise<ProjectDeleteCommit> {
    const source = this.sqliteDb.connection;
    const memberParams = { memberIds: JSON.stringify(expected) };
    return sqliteEntityTransaction(source, (tx): ProjectDeleteCommit => {
      const current = tx.all<{ conversationId: string }>(this.members(workspaceKey));
      if (!sameProjectMembership(current.map((row) => row.conversationId), expected)) {
        return { kind: "changed", count: current.length };
      }
      const pending = source.createQueryBuilder(AIChatPendingMessageEntity, "p")
        .select("1").where(MEMBER_PREDICATE, memberParams)
        .andWhere("p.status IN (:...statuses)", { statuses: PENDING_STATUSES }).limit(1);
      if (tx.all(pending).length) return { kind: "busy", owner: "queued" };
      const runs = source.createQueryBuilder(AIChatRunEntity, "r")
        .select("1").where(MEMBER_PREDICATE, memberParams)
        .andWhere("r.status IN (:...statuses)", { statuses: RUN_ACTIVE_STATUSES }).limit(1);
      if (tx.all(runs).length) return { kind: "busy", owner: "active" };

      // Retire archive and tool-output scopes before removing source data.
      // Keep tombstones so existing writers cannot publish with a stale epoch.
      const now = new Date();
      tx.run(source.createQueryBuilder().update(AIChatArchiveStateEntity).set({
        deletedAt: now,
        sourceRevision: () => "sourceRevision + 1",
        fence: () => "fence + 1",
        activeGenerationId: () => "NULL",
        activeRunId: () => "NULL",
        leaseOwner: () => "NULL",
        leaseUntilMs: () => "NULL",
        indexCursorJson: () => "NULL",
      }).where(MEMBER_PREDICATE, memberParams));
      for (const entity of [AIChatCompactionSectionEntity, AIChatContextGenerationEntity]) {
        tx.run(source.createQueryBuilder().update(entity).set({ status: "invalidated" })
          .where(MEMBER_PREDICATE, memberParams));
      }
      const outputs = source.createQueryBuilder(AIToolOutputEntity, "o")
        .select("o.outputId").where(MEMBER_PREDICATE);
      tx.run(source.createQueryBuilder().update(AIToolOutputGrantEntity).set({ revokedAt: now })
        .where(`outputId IN (${outputs.getQuery()})`, memberParams));
      tx.run(source.createQueryBuilder().update(AIToolOutputEntity).set({ outputState: "deleting" })
        .where(MEMBER_PREDICATE, memberParams)
        .andWhere("outputState IN (:...states)", {
          states: ["committed", "unavailable", "failed", "writing", "staged"],
        }));
      tx.run(source.createQueryBuilder().update(AIToolOutputScopeEntity).set({
        invalidated: true, outputEpoch: () => "lower(hex(randomblob(16)))",
      }).where(MEMBER_PREDICATE, memberParams));

      for (const entity of [
        AIChatAttachmentEntity,
        AIChatMessageEntity,
        AIChatCompactSummaryEntity,
        AIChatSessionMemoryEntity,
        AIArtifactEntity,
        AIChatPendingMessageEntity,
        WorkspaceEntity,
        AIChatConversationEntity,
      ]) {
        tx.run(source.createQueryBuilder().delete().from(entity)
          .where(MEMBER_PREDICATE, memberParams));
      }
      return { kind: "deleted" };
    });
  }
}
