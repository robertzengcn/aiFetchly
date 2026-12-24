import type { Database } from "better-sqlite3";
import type { DataSource } from "typeorm";

interface EntityQuery {
  getQueryAndParameters(): [string, unknown[]];
}

interface EntityTransaction {
  run(query: EntityQuery): { changes: number; lastInsertRowid: number | bigint };
  all<Row>(query: EntityQuery): Row[];
}

/**
 * Execute entity query builders in one synchronous SQLite transaction. The
 * shared TypeORM connection must not yield between these statements, since
 * another async caller could otherwise write inside the same transaction.
 */
export function sqliteEntityTransaction<T>(
  source: DataSource,
  operation: (transaction: EntityTransaction) => T
): T {
  const { databaseConnection: db } = source.driver as { databaseConnection?: Database };
  if (!db?.open || db.inTransaction) {
    throw new Error("SQLite is unavailable for an isolated write. Please retry.");
  }
  return db.transaction((): T => operation({
    run(query: EntityQuery): { changes: number; lastInsertRowid: number | bigint } {
      const [sql, params] = query.getQueryAndParameters();
      return db.prepare(sql).run(...params);
    },
    all<Row>(query: EntityQuery): Row[] {
      const [sql, params] = query.getQueryAndParameters();
      return db.prepare<unknown[], Row>(sql).all(...params);
    },
  })).immediate();
}
