import "reflect-metadata";
import {
  Column,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  Unique,
} from "typeorm";
import AuditableEntity from "./Auditable.entity";
import { Order } from "./order.decorator";

/**
 * Sanitized Computer Use session summary (T08; CU-SESSION-07; design §13).
 *
 * History only — never authority. Target handles, grants, native window
 * handles, observation bytes and internal paths stay in memory and are NEVER
 * persisted; a restart reads these rows to report interrupted sessions and
 * never replays an action.
 */
@Entity("computer_use_sessions")
@Unique("uq_computer_use_sessions_sessionid", ["sessionId"])
@Index("idx_computer_use_sessions_state_started", ["state", "startedAtMs"])
export class ComputerUseSessionEntity extends AuditableEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Order(1)
  @Column("varchar", { length: 64, nullable: false, unique: true })
  sessionId!: string;

  @Order(2)
  @Column("varchar", { length: 256, nullable: false })
  targetWindowId!: string;

  /** Untrusted window title, bounded. */
  @Order(3)
  @Column("varchar", { length: 200, nullable: true })
  targetWindowTitle!: string | null;

  @Order(4)
  @Column("int", { nullable: true })
  targetProcessId!: number | null;

  @Order(5)
  @Column("varchar", { length: 16, nullable: false })
  plannerMode!: string;

  @Order(6)
  @Column("varchar", { length: 120, nullable: true })
  groundingModelRuntimeId!: string | null;

  /** STARTING | READY | ... | STOPPED | FAILED | INTERRUPTED. */
  @Order(7)
  @Column("varchar", { length: 16, nullable: false })
  state!: string;

  @Order(8)
  @Column("int", { nullable: false, default: 1 })
  generation!: number;

  @Order(9)
  @Column("bigint", { nullable: false, default: 0 })
  startedAtMs!: number;

  @Order(10)
  @Column("bigint", { nullable: true })
  stoppedAtMs!: number | null;

  /** user_request | handoff | stop_hotkey | authority_revoked | app_quit | display_change | app_restart ... */
  @Order(11)
  @Column("varchar", { length: 32, nullable: true })
  stopReason!: string | null;

  @Order(12)
  @Column("varchar", { length: 64, nullable: true })
  modelVersion!: string | null;

  @Order(13)
  @Column("varchar", { length: 64, nullable: true })
  runtimeVersion!: string | null;
}
