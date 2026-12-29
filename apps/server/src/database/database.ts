import { mkdir } from "node:fs/promises";

import SqliteDatabase from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";

import { resolveDatabasePath } from "../config/data-directory.js";
import {
  anotherServerError,
  migrateDatabase,
} from "./migrations/migrate-database.js";
import type { DatabaseSchema } from "./schema/database-schema.js";
import { isBusy } from "./writes/immediate-transaction.js";

export interface OpenDatabaseOptions {
  dataDirectory: string;
  /**
   * How long SQLite blocks waiting for another connection's lock. Defaults to
   * 0 because better-sqlite3 waits synchronously, freezing the event loop;
   * callers retry asynchronously instead. Applies once the database is open.
   */
  busyTimeoutMs?: number | undefined;
}

/**
 * How long opening and migrating waits for a second server's lock. Kysely
 * records a migration after it commits, and a second server starting at that
 * moment would otherwise make the record fail, which no later start gets past.
 * Freezing the event loop is harmless here, since nothing else runs yet.
 */
const OPENING_BUSY_TIMEOUT_MS = 5_000;

export interface KraziDatabase {
  readonly db: Kysely<DatabaseSchema>;
  readonly databasePath: string;

  /** Releases the SQLite handle so shutdown and Windows cleanup are reliable. */
  close(): Promise<void>;
}

// Opens a migrated local database whose complete lifecycle is owned by the caller.
export async function openDatabase(
  options: OpenDatabaseOptions,
): Promise<KraziDatabase> {
  const { dataDirectory, busyTimeoutMs = 0 } = options;
  await mkdir(dataDirectory, { recursive: true });

  const databasePath = resolveDatabasePath(dataDirectory);
  const sqlite = new SqliteDatabase(databasePath, {
    timeout: OPENING_BUSY_TIMEOUT_MS,
  });
  try {
    sqlite.pragma("foreign_keys = ON");
    // WAL lets readers proceed while a writer holds BEGIN IMMEDIATE.
    sqlite.pragma("journal_mode = WAL");
  } catch (error) {
    sqlite.close();
    // SQLite does not always wait here while another server creates the file.
    throw isBusy(error) ? anotherServerError(error) : error;
  }

  const db = new Kysely<DatabaseSchema>({
    dialect: new SqliteDialect({ database: sqlite }),
  });

  try {
    await migrateDatabase(db);
    sqlite.pragma(`busy_timeout = ${busyTimeoutMs}`);
  } catch (error) {
    await db.destroy();
    throw error;
  }

  let closed = false;

  return {
    db,
    databasePath,

    // Makes duplicate shutdown paths harmless while closing the real connection once.
    async close(): Promise<void> {
      if (closed) {
        return;
      }

      closed = true;
      await db.destroy();
    },
  };
}
