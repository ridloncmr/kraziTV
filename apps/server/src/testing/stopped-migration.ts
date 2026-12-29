import SqliteDatabase from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import type { Migration } from "kysely/migration";

/**
 * Runs a migration on its own connection and stops it just before the first
 * statement matching `stopBefore`, as a kill or a full disk would. Rejects if
 * the migration never reaches such a statement, so a test cannot pass without
 * a stop. Matches the text SQLite gets, which includes `commit`.
 */
export async function stopMigrationBefore(
  databasePath: string,
  migration: Migration,
  stopBefore: RegExp,
): Promise<void> {
  const sqlite = new SqliteDatabase(databasePath);
  sqlite.pragma("foreign_keys = ON");
  const stopped = new Error(`Stopped before ${String(stopBefore)}`);
  const prepare = sqlite.prepare.bind(sqlite);
  sqlite.prepare = (source: string) => {
    if (stopBefore.test(source)) throw stopped;
    return prepare(source);
  };
  const db = new Kysely<unknown>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  try {
    await migration.up(db);
  } catch (error) {
    if (error === stopped) return;
    throw error;
  } finally {
    await db.destroy();
  }
  throw new Error(`The migration never reached ${String(stopBefore)}`);
}
