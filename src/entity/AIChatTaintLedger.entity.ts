import { Entity, Column, PrimaryGeneratedColumn, Index } from "typeorm";
import AuditableEntity from "@/entity/Auditable.entity";
import type { ConversationTaintLevel } from "@/entityTypes/untrustedContentTypes";

/**
 * One row per conversation: the highest taint observed, bounded recent
 * untrusted sources, and normalized indicators (technical design §8.1).
 * Deleted together with the conversation (UCS-11).
 */
@Entity("ai_chat_taint_ledger")
@Index(["conversation_id"], { unique: true })
export class AIChatTaintLedgerEntity extends AuditableEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Column("varchar", { length: 255 })
  conversation_id!: string;

  /** Highest taint observed in this conversation: "none" | "low" | "high". */
  @Column("varchar", { length: 16, default: "none" })
  taint_level!: ConversationTaintLevel;

  /** Count of untrusted source events recorded in this conversation. */
  @Column("integer", { default: 0 })
  source_count!: number;

  /** Count of source events with injection_detected=true. */
  @Column("integer", { default: 0 })
  injection_warning_count!: number;

  /**
   * Bounded JSON array (max 50 most recent) of TaintSourceRecord.
   */
  @Column("text", { default: "[]" })
  sources_json!: string;

  /**
   * Bounded JSON object of normalized untrusted indicators
   * (capped at 500 entries per bucket, FIFO eviction).
   */
  @Column("text", { default: "{}" })
  untrusted_indicators_json!: string;

  /**
   * Bounded JSON object of normalized trusted indicators extracted from user
   * messages, loop prompts, and trusted DB queries.
   */
  @Column("text", { default: "{}" })
  trusted_indicators_json!: string;

  /**
   * Bounded JSON array of allowed URLs discovered from user messages, search
   * results, or anchor links on already-read pages (max 1000).
   */
  @Column("text", { default: "[]" })
  discovered_urls_json!: string;
}
