import { BaseDb } from "@/model/Basedb";
import { Repository } from "typeorm";
import { AIChatTaintLedgerEntity } from "@/entity/AIChatTaintLedger.entity";
import { AIChatTaintAuditEntity } from "@/entity/AIChatTaintAudit.entity";
import type {
  ConversationTaintLevel,
  TaintSinkDecisionKind,
} from "@/entityTypes/untrustedContentTypes";

/**
 * Data access for the conversation taint ledger and its audit log
 * (technical design §8.2). Worker-isolated via BaseDb.
 */
export class AIChatTaintLedgerModel extends BaseDb {
  private ledgerRepository: Repository<AIChatTaintLedgerEntity>;
  private auditRepository: Repository<AIChatTaintAuditEntity>;

  constructor(filepath: string) {
    super(filepath);
    this.ledgerRepository = this.sqliteDb.connection.getRepository(
      AIChatTaintLedgerEntity,
    );
    this.auditRepository = this.sqliteDb.connection.getRepository(
      AIChatTaintAuditEntity,
    );
  }

  async getByConversationId(
    conversationId: string,
  ): Promise<AIChatTaintLedgerEntity | null> {
    return this.ledgerRepository.findOne({
      where: { conversation_id: conversationId },
    });
  }

  async insertLedger(
    entity: Partial<AIChatTaintLedgerEntity>,
  ): Promise<AIChatTaintLedgerEntity> {
    return this.ledgerRepository.save(entity);
  }

  async updateLedger(
    id: number,
    data: Partial<AIChatTaintLedgerEntity>,
  ): Promise<void> {
    await this.ledgerRepository.update(id, data);
  }

  async deleteByConversationId(conversationId: string): Promise<void> {
    await this.ledgerRepository.delete({ conversation_id: conversationId });
    await this.auditRepository.delete({ conversation_id: conversationId });
  }

  async appendAudit(entry: {
    conversationId: string;
    taskRunId?: number | null;
    toolCallId?: string | null;
    toolName: string;
    taintLevel: ConversationTaintLevel;
    decision: TaintSinkDecisionKind;
    sourceOrigins: readonly string[];
    provenanceFlags?: readonly string[] | null;
  }): Promise<void> {
    await this.auditRepository.insert({
      conversation_id: entry.conversationId,
      task_run_id: entry.taskRunId ?? null,
      tool_call_id: entry.toolCallId ?? null,
      tool_name: entry.toolName,
      taint_level: entry.taintLevel,
      decision: entry.decision,
      source_origins_json: JSON.stringify([...entry.sourceOrigins]),
      provenance_flags_json:
        entry.provenanceFlags && entry.provenanceFlags.length > 0
          ? JSON.stringify([...entry.provenanceFlags])
          : null,
    });
  }

  async countAuditByDecision(
    conversationId: string,
    decisions: readonly TaintSinkDecisionKind[],
  ): Promise<number> {
    return this.auditRepository.count({
      where: decisions.map((decision) => ({
        conversation_id: conversationId,
        decision,
      })),
    });
  }
}
