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
 * Sanitized Computer Use action outcome (T08; CU-VISION-06; design §13).
 *
 * Dispatch, verification and uncertainty are recorded SEPARATELY. The action
 * request itself — target handles, points, typed text, key chords — is never
 * persisted: it can carry credentials and it must never be replayed.
 */
@Entity("computer_use_actions")
@Unique("uq_computer_use_actions_actionid", ["actionId"])
@Index("idx_computer_use_actions_session_id", ["sessionId", "id"])
export class ComputerUseActionEntity extends AuditableEntity {
  @PrimaryGeneratedColumn()
  id!: number;

  @Order(1)
  @Column("varchar", { length: 128, nullable: false, unique: true })
  actionId!: string;

  @Order(2)
  @Column("varchar", { length: 64, nullable: false })
  sessionId!: string;

  @Order(3)
  @Column("int", { nullable: false })
  generation!: number;

  @Order(4)
  @Column("varchar", { length: 32, nullable: false })
  actionKind!: string;

  @Order(5)
  @Column("varchar", { length: 32, nullable: false })
  actionClass!: string;

  /** not_dispatched | dispatched | failed | uncertain */
  @Order(6)
  @Column("varchar", { length: 16, nullable: false })
  outcome!: string;

  /** satisfied | unsatisfied | unknown */
  @Order(7)
  @Column("varchar", { length: 16, nullable: false, default: "unknown" })
  verification!: string;

  @Order(8)
  @Column("bigint", { nullable: true })
  dispatchedAtMs!: number | null;

  @Order(9)
  @Column("varchar", { length: 64, nullable: true })
  errorCode!: string | null;

  /** Bounded, path-free verification reason. */
  @Order(10)
  @Column("varchar", { length: 200, nullable: true })
  verificationReason!: string | null;
}
