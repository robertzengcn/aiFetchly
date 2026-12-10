import { BaseDb } from "@/model/Basedb";
import { Repository, MoreThan, In } from "typeorm";
import { EmailAutoReplyAuditLogEntity } from "@/entity/EmailAutoReplyAuditLog.entity";
import { EmailReplyDraftEntity } from "@/entity/EmailReplyDraft.entity";
import { EmailReceivedMessageEntity } from "@/entity/EmailReceivedMessage.entity";
import { SortBy } from "@/entityTypes/commonType";

export type HydratedAutoReplyAuditLog = EmailAutoReplyAuditLogEntity & {
  messageSubject?: string | null;
};
import {
  EmailAutoReplyDecisionStatus,
  EmailMessageClassification,
} from "@/entityTypes/emailReceiveTypes";
import { parseAndStrip } from "@/utils/parseAndStrip";
import { emailAutoReplyAuditLogWriteSchema } from "@/schemas/entity/emailAutoReplyAuditLog";

export interface AutoReplyAuditListInput {
  emailServiceId?: number;
  decisionStatus?: EmailAutoReplyDecisionStatus;
  classification?: EmailMessageClassification;
  senderSearch?: string;
  dateStart?: string;
  dateEnd?: string;
  search?: string;
  page: number;
  size: number;
  sortby?: SortBy;
}

export class EmailAutoReplyAuditLogModel extends BaseDb {
  private repository: Repository<EmailAutoReplyAuditLogEntity>;

  constructor(filepath: string) {
    super(filepath);
    this.repository = this.sqliteDb.connection.getRepository(
      EmailAutoReplyAuditLogEntity
    );
  }

  async create(entity: EmailAutoReplyAuditLogEntity): Promise<number> {
    const stripped = parseAndStrip(
      entity,
      emailAutoReplyAuditLogWriteSchema()
    ) as unknown as EmailAutoReplyAuditLogEntity;
    const saved = await this.repository.save(stripped);
    return saved.id;
  }

  private applyFilters(
    qb: ReturnType<
      Repository<EmailAutoReplyAuditLogEntity>["createQueryBuilder"]
    >,
    input: AutoReplyAuditListInput
  ) {
    if (input.emailServiceId) {
      qb = qb.andWhere("log.emailServiceId = :emailServiceId", {
        emailServiceId: input.emailServiceId,
      });
    }
    if (input.decisionStatus) {
      qb = qb.andWhere("log.decisionStatus = :decisionStatus", {
        decisionStatus: input.decisionStatus,
      });
    }
    if (input.classification) {
      qb = qb.andWhere("log.classification = :classification", {
        classification: input.classification,
      });
    }
    if (input.dateStart) {
      qb = qb.andWhere("log.createdAt >= :dateStart", {
        dateStart: input.dateStart,
      });
    }
    if (input.dateEnd) {
      qb = qb.andWhere("log.createdAt <= :dateEnd", { dateEnd: input.dateEnd });
    }
    if (input.senderSearch) {
      qb = qb.andWhere("log.metadataJson LIKE :senderSearch", {
        senderSearch: `%${input.senderSearch}%`,
      });
    }
    if (input.search) {
      qb = qb.andWhere(
        "(log.reason LIKE :search OR log.generatedSubject LIKE :search OR log.sentSubject LIKE :search OR log.errorMessage LIKE :search)",
        { search: `%${input.search}%` }
      );
    }
    return qb;
  }

  async list(
    input: AutoReplyAuditListInput
  ): Promise<HydratedAutoReplyAuditLog[]> {
    let qb = this.repository.createQueryBuilder("log");
    qb = this.applyFilters(qb, input);

    if (input.sortby?.key && input.sortby?.order) {
      const key = input.sortby.key.toLowerCase();
      const order = input.sortby.order.toLowerCase();
      const allowKeys = ["id", "createdat", "decisionstatus", "confidence"];
      const allowOrders = ["asc", "desc"];
      if (allowKeys.includes(key) && allowOrders.includes(order)) {
        qb = qb.orderBy(`log.${key}`, order.toUpperCase() as "ASC" | "DESC");
      } else {
        qb = qb.orderBy("log.createdAt", "DESC");
      }
    } else {
      qb = qb.orderBy("log.createdAt", "DESC");
    }
    qb = qb.skip(input.page).take(input.size);
    const rows = await qb.getMany();
    return await this.hydrateSubjects(rows);
  }

  async count(input: AutoReplyAuditListInput): Promise<number> {
    let qb = this.repository.createQueryBuilder("log");
    qb = this.applyFilters(qb, input);
    return await qb.getCount();
  }

  async readWithRelations(
    id: number
  ): Promise<HydratedAutoReplyAuditLog | null> {
    const row = await this.repository.findOne({ where: { id } });
    if (!row) return null;
    const [hydrated] = await this.hydrateSubjects([row]);
    return hydrated ?? row;
  }

  /**
   * Hydrate missing subjects/body previews from the linked draft and attach the
   * original inbound message subject. Ensures existing mirrored rows (written
   * before subject mirroring) and skipped/blocked rows (no draft) display the
   * real email title instead of `(no subject)`.
   */
  private async hydrateSubjects(
    rows: EmailAutoReplyAuditLogEntity[]
  ): Promise<HydratedAutoReplyAuditLog[]> {
    if (rows.length === 0) return [];
    const draftIds = Array.from(
      new Set(
        rows
          .filter(
            (r) =>
              r.draftId !== null &&
              r.draftId !== undefined &&
              (!r.sentSubject || !r.generatedSubject)
          )
          .map((r) => r.draftId as number)
      )
    );
    const messageIds = Array.from(
      new Set(rows.map((r) => r.messageId).filter((id) => id > 0))
    );
    const draftMap = await this.loadDraftSubjectMap(draftIds);
    const messageSubjectMap = await this.loadMessageSubjectMap(messageIds);
    return rows.map((row) => this.applyHydratedSubject(row, draftMap, messageSubjectMap));
  }

  private async loadDraftSubjectMap(
    draftIds: number[]
  ): Promise<Map<number, { subject: string | null; bodyPreview: string | null }>> {
    const map = new Map<number, { subject: string | null; bodyPreview: string | null }>();
    if (draftIds.length === 0) return map;
    const drafts = await this.sqliteDb.connection
      .getRepository(EmailReplyDraftEntity)
      .find({
        where: { id: In(draftIds) },
        select: ["id", "subject", "bodyText"],
      });
    for (const d of drafts) {
      map.set(d.id, {
        subject: d.subject ?? null,
        bodyPreview: d.bodyText ? d.bodyText.slice(0, 400) : null,
      });
    }
    return map;
  }

  private async loadMessageSubjectMap(
    messageIds: number[]
  ): Promise<Map<number, string | null>> {
    const map = new Map<number, string | null>();
    if (messageIds.length === 0) return map;
    const messages = await this.sqliteDb.connection
      .getRepository(EmailReceivedMessageEntity)
      .find({
        where: { id: In(messageIds) },
        select: ["id", "subject"],
      });
    for (const m of messages) {
      map.set(m.id, m.subject ?? null);
    }
    return map;
  }

  private applyHydratedSubject(
    row: EmailAutoReplyAuditLogEntity,
    draftMap: Map<number, { subject: string | null; bodyPreview: string | null }>,
    messageSubjectMap: Map<number, string | null>
  ): HydratedAutoReplyAuditLog {
    const enriched: HydratedAutoReplyAuditLog = Object.assign(row, {
      messageSubject: messageSubjectMap.get(row.messageId) ?? null,
    });
    const draft = row.draftId !== null ? draftMap.get(row.draftId) : undefined;
    if (!draft) return enriched;
    if (row.decisionStatus === "auto_sent") {
      enriched.sentSubject = enriched.sentSubject || draft.subject;
      enriched.sentBodyPreview = enriched.sentBodyPreview || draft.bodyPreview;
    } else if (!enriched.generatedSubject) {
      enriched.generatedSubject = draft.subject;
      enriched.generatedBodyPreview = enriched.generatedBodyPreview || draft.bodyPreview;
    }
    return enriched;
  }

  // ---- Policy-evaluator send counters ----

  /** Count auto-replies sent for a service since the given UTC timestamp. */
  async countAutoSentSince(
    emailServiceId: number,
    sinceISO: string
  ): Promise<number> {
    return await this.repository.count({
      where: {
        emailServiceId,
        decisionStatus: "auto_sent",
        createdAt: MoreThan(new Date(sinceISO)),
      },
    });
  }

  /** Count auto-replies sent for a thread (by the message ids sharing its thread key). */
  async countAutoSentForMessageIds(
    emailServiceId: number,
    messageIds: number[]
  ): Promise<number> {
    if (messageIds.length === 0) return 0;
    return await this.repository.count({
      where: {
        emailServiceId,
        decisionStatus: "auto_sent",
        messageId: In(messageIds),
      },
    });
  }

  /** Most-recent auto-reply timestamp for a service (cooldown / quiet-hours use). */
  async lastAutoSentAt(emailServiceId: number): Promise<Date | null> {
    const row = await this.repository.findOne({
      where: { emailServiceId, decisionStatus: "auto_sent" },
      order: { createdAt: "DESC" },
    });
    return row?.createdAt ?? null;
  }
}
