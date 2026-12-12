import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Additive tables for the untrusted-content-safety taint ledger (technical
 * design §8.1) plus opt-in/cap columns on ai_message_task and digest columns
 * on ai_message_task_run (§12.1).
 *
 * Dev's SqliteDb uses `synchronize: true` (chain dormant) — this migration
 * covers the CLI-managed path only. `down` is a deliberate additive-only
 * no-op (0002/0004/0005 convention).
 */
export class UntrustedContentSafety00061788560000000 implements MigrationInterface {
  name = "UntrustedContentSafety00061788560000000";

  private async hasTable(
    queryRunner: QueryRunner,
    table: string
  ): Promise<boolean> {
    const rows = await queryRunner.query(
      `SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = '${table}'`
    );
    return Number(rows?.[0]?.n ?? 0) > 0;
  }

  private async hasColumn(
    queryRunner: QueryRunner,
    table: string,
    column: string
  ): Promise<boolean> {
    if (!(await this.hasTable(queryRunner, table))) {
      return false;
    }
    const rows = await queryRunner.query(
      `SELECT COUNT(*) AS n FROM pragma_table_info('${table}') WHERE name = '${column}'`
    );
    return Number(rows?.[0]?.n ?? 0) > 0;
  }

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await this.hasTable(queryRunner, "ai_chat_taint_ledger"))) {
      await queryRunner.query(
        `CREATE TABLE "ai_chat_taint_ledger" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "conversation_id" varchar(255) NOT NULL,
          "taint_level" varchar(16) NOT NULL DEFAULT 'none',
          "source_count" integer NOT NULL DEFAULT 0,
          "injection_warning_count" integer NOT NULL DEFAULT 0,
          "sources_json" text NOT NULL DEFAULT '[]',
          "untrusted_indicators_json" text NOT NULL DEFAULT '{}',
          "trusted_indicators_json" text NOT NULL DEFAULT '{}',
          "discovered_urls_json" text NOT NULL DEFAULT '[]',
          "createdAt" datetime DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" datetime DEFAULT CURRENT_TIMESTAMP
        )`
      );
      await queryRunner.query(
        `CREATE UNIQUE INDEX "IDX_aictl_conversation_id" ON "ai_chat_taint_ledger" ("conversation_id")`
      );
    }
    if (!(await this.hasTable(queryRunner, "ai_chat_taint_audit"))) {
      await queryRunner.query(
        `CREATE TABLE "ai_chat_taint_audit" (
          "id" integer PRIMARY KEY AUTOINCREMENT NOT NULL,
          "conversation_id" varchar(255) NOT NULL,
          "task_run_id" integer,
          "tool_name" varchar(128) NOT NULL,
          "taint_level" varchar(16) NOT NULL,
          "decision" varchar(32) NOT NULL,
          "source_origins_json" text NOT NULL DEFAULT '[]',
          "provenance_flags_json" text,
          "createdAt" datetime DEFAULT CURRENT_TIMESTAMP,
          "updatedAt" datetime DEFAULT CURRENT_TIMESTAMP
        )`
      );
      await queryRunner.query(
        `CREATE INDEX "IDX_aicta_conv_created" ON "ai_chat_taint_audit" ("conversation_id", "createdAt")`
      );
      await queryRunner.query(
        `CREATE INDEX "IDX_aicta_task_run" ON "ai_chat_taint_audit" ("task_run_id")`
      );
    }
    const taskColumns: Array<{ name: string; ddl: string }> = [
      { name: "untrusted_sink_opt_in_json", ddl: "text" },
      { name: "max_untrusted_email_actions_per_run", ddl: "int NOT NULL DEFAULT 20" },
      { name: "max_untrusted_file_writes_per_run", ddl: "int NOT NULL DEFAULT 20" },
    ];
    for (const column of taskColumns) {
      if (!(await this.hasColumn(queryRunner, "ai_message_task", column.name))) {
        await queryRunner.query(
          `ALTER TABLE "ai_message_task" ADD COLUMN "${column.name}" ${column.ddl}`
        );
      }
    }
    const runColumns: Array<{ name: string; ddl: string }> = [
      { name: "safety_digest_json", ddl: "text" },
      { name: "had_untrusted_security_signal", ddl: "boolean NOT NULL DEFAULT 0" },
    ];
    for (const column of runColumns) {
      if (!(await this.hasColumn(queryRunner, "ai_message_task_run", column.name))) {
        await queryRunner.query(
          `ALTER TABLE "ai_message_task_run" ADD COLUMN "${column.name}" ${column.ddl}`
        );
      }
    }
  }

  public async down(): Promise<void> {
    // Additive-only: deliberately a no-op.
  }
}
