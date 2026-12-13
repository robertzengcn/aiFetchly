import { Entity, Column, PrimaryGeneratedColumn, Index } from "typeorm";
import AuditableEntity from "@/entity/Auditable.entity";
import type {
  ConversationTaintLevel,
  TaintSinkDecisionKind,
} from "@/entityTypes/untrustedContentTypes";

/**
 * Append-only audit log for post-taint sink decisions (UCS-17d, UCS-24).
 * Stores origins and redacted provenance flag kinds only — never page
 * content or PII.
 */
@Entity("ai_chat_taint_audit")
@Index(["conversation_id", "createdAt"])
@Index(["task_run_id"])
export class AIChatTaintAuditEntity extends AuditableEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column("varchar", { length: 255 })
  conversation_id!: string;

  @Column("integer", { nullable: true })
  task_run_id!: number | null;

  @Column("varchar", { length: 128 })
  tool_name!: string;

  @Column("varchar", { length: 16 })
  taint_level!: ConversationTaintLevel;

  @Column("varchar", { length: 32 })
  decision!: TaintSinkDecisionKind;

  /** U16: exact pending tool call this decision belongs to, when known. */
  @Column("varchar", { length: 128, nullable: true })
  tool_call_id!: string | null;

  /** JSON array of source origins active at decision time. */
  @Column("text", { default: "[]" })
  source_origins_json!: string;

  /** Redacted provenance flag kinds (e.g. ["to:untrusted_email"]), never raw PII. */
  @Column("text", { nullable: true })
  provenance_flags_json!: string | null;
}
