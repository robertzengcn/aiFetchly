import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Sanitized Computer Use history tables (T08; design §13). Additive only:
 * `computer_use_sessions` (session summaries, never authority) and
 * `computer_use_actions` (dispatch / verification / uncertainty recorded
 * separately, never the request). Dev's SqliteDb uses `synchronize: true`
 * (chain dormant) — this covers the CLI-managed path. `down` is a deliberate
 * additive-only no-op (0002/0004/0005 convention).
 */
export class ComputerUseHistory00061788652800000 implements MigrationInterface {
  name = "ComputerUseHistory00061788652800000";

  private async hasTable(queryRunner: QueryRunner, table: string): Promise<boolean> {
    const rows = await queryRunner.query(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = '${table}'`
    );
    return Number(rows?.[0]?.n ?? 0) > 0;
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await this.hasTable(queryRunner, "computer_use_sessions"))) {
      await queryRunner.query(`
        CREATE TABLE "computer_use_sessions" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "sessionId" varchar(64) NOT NULL,
          "targetWindowId" varchar(256) NOT NULL,
          "targetWindowTitle" varchar(200),
          "targetProcessId" integer,
          "plannerMode" varchar(16) NOT NULL,
          "groundingModelRuntimeId" varchar(120),
          "state" varchar(16) NOT NULL,
          "generation" integer NOT NULL DEFAULT 1,
          "startedAtMs" bigint NOT NULL DEFAULT 0,
          "stoppedAtMs" bigint,
          "stopReason" varchar(32),
          "modelVersion" varchar(64),
          "runtimeVersion" varchar(64),
          "createdAt" datetime DEFAULT (CURRENT_TIMESTAMP),
          "updatedAt" datetime DEFAULT (CURRENT_TIMESTAMP),
          CONSTRAINT "uq_computer_use_sessions_sessionid" UNIQUE ("sessionId")
        )
      `);
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "idx_computer_use_sessions_state_started" ON "computer_use_sessions" ("state", "startedAtMs")`
      );
    }
    if (!(await this.hasTable(queryRunner, "computer_use_actions"))) {
      await queryRunner.query(`
        CREATE TABLE "computer_use_actions" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "actionId" varchar(128) NOT NULL,
          "sessionId" varchar(64) NOT NULL,
          "generation" integer NOT NULL,
          "actionKind" varchar(32) NOT NULL,
          "actionClass" varchar(32) NOT NULL,
          "outcome" varchar(16) NOT NULL,
          "verification" varchar(16) NOT NULL DEFAULT 'unknown',
          "dispatchedAtMs" bigint,
          "errorCode" varchar(64),
          "verificationReason" varchar(200),
          "createdAt" datetime DEFAULT (CURRENT_TIMESTAMP),
          "updatedAt" datetime DEFAULT (CURRENT_TIMESTAMP),
          CONSTRAINT "uq_computer_use_actions_actionid" UNIQUE ("actionId")
        )
      `);
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "idx_computer_use_actions_session_id" ON "computer_use_actions" ("sessionId", "id")`
      );
    }
  }

  public async down(): Promise<void> {
    // Additive-only migration (0002/0004/0005 convention).
  }
}
