import { AsyncLocalStorage } from "node:async_hooks";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";

import SqliteDatabase from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
} from "../../testing/test-environment.js";
import type { DatabaseSchema } from "../schema/database-schema.js";
import { migrateDatabase } from "./migrate-database.js";

afterEach(cleanUpTestEnvironment);

/** The last migration v1.0.0 shipped. Later ones first run on an upgrade. */
const LAST_IN_1_0 = 37;

/** Kysely's own statement, run after each migration to record it as applied. */
const RECORDS_A_MIGRATION = /^insert into "kysely_migration" /;

/** Sees each statement before it is prepared, and may throw in its place. */
type Interrupt = (
  statement: string,
  index: number,
  sqlite: SqliteDatabase.Database,
) => void;

/**
 * Opens a database file whose every statement passes `interrupt` first. Never
 * blocks on a lock, since two connections in one test share a thread.
 */
function openInterrupted(path: string, interrupt: Interrupt) {
  const sqlite = new SqliteDatabase(path, { timeout: 0 });
  sqlite.pragma("foreign_keys = ON");
  // Nothing here outlives the test, so waiting for the disk only slows it.
  sqlite.pragma("synchronous = OFF");
  const prepare = sqlite.prepare.bind(sqlite);
  let prepared = 0;
  sqlite.prepare = (statement: string) => {
    // Counted first, so a refused statement and the rollback after it differ.
    prepared += 1;
    interrupt(statement, prepared - 1, sqlite);
    return prepare(statement);
  };
  return new Kysely<DatabaseSchema>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
}

/** Migrates a database file and closes it, whatever `interrupt` does. */
async function migrateFile(path: string, interrupt: Interrupt = () => {}) {
  const db = openInterrupted(path, interrupt);
  try {
    await migrateDatabase(db);
  } finally {
    await db.destroy();
  }
}

/**
 * Applies the migrations from one version to another and commits them, as a
 * build that ended there did. Returns whether that version exists.
 */
async function applyMigrations(path: string, first: number, last: number) {
  let recorded = first - 1;
  await migrateFile(path, (statement, _, sqlite) => {
    if (recorded === last) {
      if (sqlite.inTransaction) sqlite.exec("commit");
      throw new Error("The next migration is not wanted");
    }
    if (RECORDS_A_MIGRATION.test(statement)) recorded += 1;
  }).catch((error: unknown) => {
    if (recorded < last) throw error;
  });
  return recorded === last;
}

/** Reads a database file's whole schema and every row of every table. */
function readAll(path: string) {
  const sqlite = new SqliteDatabase(path);
  const schema = sqlite
    .prepare("select type, name, sql from sqlite_master order by type, name")
    .all() as { type: string; name: string; sql: string }[];
  const rows = schema
    .filter(({ type }) => type === "table")
    .map(({ name }) => ({
      table: name,
      rows: sqlite.prepare(`select * from "${name}"`).all() as object[],
    }));
  sqlite.close();
  return { schema, rows };
}

/** The owner's data, by the migration that first has somewhere to put it. */
const ROWS_ADDED_AFTER: Readonly<Record<number, string>> = {
  1: `
    insert into media_roots (id, path, path_key, enabled, created_at, updated_at)
    values
      ('root', '/media', '/media', 1, 0, 0),
      ('other', '/other', '/other', 1, 0, 0);
    insert into media_items (id, media_root_id, path, path_key, title,
      duration_ms, has_audio, status, created_at, updated_at, last_seen_at)
    values
      ('a', 'root', '/media/a.mkv', '/media/a.mkv', 'A', 1000, 1,
        'available', 0, 0, 0),
      ('b', 'root', '/media/b.mkv', '/media/b.mkv', 'B', 2000, 1,
        'available', 0, 0, 0);`,
  [LAST_IN_1_0]: `
    insert into channels (id, number, name, enabled, created_at, updated_at)
    values ('channel', '4', 'Four', 1, 0, 0);
    insert into media_collections (id, name, created_at, updated_at)
    values ('collection', 'Both', 0, 0);
    insert into media_collection_items
      (media_collection_id, media_item_id, position, created_at)
    values ('collection', 'a', 0, 0), ('collection', 'b', 1, 0);
    insert into schedule_entries (id, channel_id, media_item_id, title,
      starts_at, ends_at, duration_ms, sequence_number, media_collection_id,
      created_at, updated_at)
    values ('entry', 'channel', 'a', 'A', 0, 1000, 1000, 0, 'collection', 0, 0);`,
  45: `
    insert into media_chapters (media_item_id, position, start_ms)
    values ('a', 0, 500);`,
};

/**
 * Adds a version's rows, and dates every migration to a time no test runs at,
 * so one that was undone and applied again shows.
 */
function addRows(path: string, version: number) {
  const sqlite = new SqliteDatabase(path);
  sqlite.pragma("foreign_keys = ON");
  sqlite.exec(ROWS_ADDED_AFTER[version] ?? "");
  sqlite.exec(
    "update kysely_migration set timestamp = '2026-01-01T00:00:00.000Z'",
  );
  sqlite.close();
}

/** Makes a v1.0.0 database, and lists the statements that upgrade it. */
async function databaseFrom1_0() {
  const directory = await createTemporaryDirectory();
  const original = join(directory, "v1.0.0.sqlite");
  await applyMigrations(original, 1, 1);
  addRows(original, 1);
  await applyMigrations(original, 2, LAST_IN_1_0);
  addRows(original, LAST_IN_1_0);
  const copy = async (name: string | number) => {
    const path = join(directory, `${name}.sqlite`);
    await copyFile(original, path);
    return path;
  };
  const statements: string[] = [];
  await migrateFile(await copy("whole"), (statement) => {
    statements.push(statement);
  });
  expect(statements.some((one) => RECORDS_A_MIGRATION.test(one))).toBe(true);
  return { original, copy, statements };
}

// These cover every migration v1.0.0 did not ship, without naming one, so a new
// one is covered as it is added. `migrateDatabase` says how to write one.
describe("migrateDatabase, upgrading from v1.0.0", () => {
  // A database already at the newest version is the last one here.
  it("keeps every row of a database that any later version made", async () => {
    const { copy } = await databaseFrom1_0();
    const whole = await copy("alone");
    await migrateFile(whole);
    const { schema } = readAll(whole);
    const next = await copy("next");

    let version = LAST_IN_1_0;
    for (;;) {
      const path = `${next}-${version}`;
      await copyFile(next, path);
      const before = readAll(path);
      await migrateFile(path);

      const after = readAll(path);
      expect(after.schema).toEqual(schema);
      // Migrations may add columns, tables, and rows, and never take one away.
      for (const { table, rows } of before.rows) {
        expect(
          after.rows.find((other) => other.table === table)?.rows,
          `${table} from version ${version}`,
        ).toEqual(
          expect.arrayContaining(
            rows.map((row) => expect.objectContaining(row) as unknown),
          ),
        );
      }
      version += 1;
      if (!(await applyMigrations(next, version, version))) break;
      addRows(next, version);
    }
    expect(version).toBeGreaterThan(LAST_IN_1_0 + 1);
  });

  it("changes nothing when it is stopped before any statement", async () => {
    const { original, copy, statements } = await databaseFrom1_0();
    const before = readAll(original);

    for (const [stop, statement] of statements.entries()) {
      const path = await copy(stop);
      // Every later statement fails too, even a rollback, as after a kill.
      await expect(
        migrateFile(path, (_, index) => {
          if (index >= stop) throw new Error("The server was stopped");
        }),
      ).rejects.toThrow();
      expect(readAll(path), `stopped before ${statement}`).toEqual(before);
    }
  });

  // SQLite can end the transaction itself when the disk fills.
  it("changes nothing and says so when the disk fills", async () => {
    const { original, copy, statements } = await databaseFrom1_0();
    const before = readAll(original);

    for (const [stop, statement] of statements.entries()) {
      const path = await copy(stop);
      await expect(
        migrateFile(path, (_, index, sqlite) => {
          if (index === stop) failAsDiskFull(sqlite);
        }),
        `full at ${statement}`,
      ).rejects.toThrow("because the disk is full");
      expect(readAll(path), `full at ${statement}`).toEqual(before);
    }
  });

  // Foreign keys stay on inside a transaction, so dropping a table deletes or
  // clears the rows that refer to it, and turning them off does nothing.
  it("drops no table that another refers to", async () => {
    const { copy } = await databaseFrom1_0();
    const failures: string[] = [];

    await migrateFile(await copy("dropped"), (statement, _, sqlite) => {
      if (/^\s*pragma\s+foreign_keys\b/i.test(statement)) {
        failures.push(statement);
      }
      const dropped = /^\s*drop table (?:if exists )?["`[]?(\w+)/i.exec(
        statement,
      )?.[1];
      if (dropped === undefined) return;
      if (tablesReferringTo(sqlite, dropped).length > 0) {
        failures.push(statement);
      }
    });

    expect(failures).toEqual([]);
  });
});

/** Fails as SQLite does when the disk fills, ending any open transaction. */
function failAsDiskFull(sqlite: SqliteDatabase.Database): never {
  if (sqlite.inTransaction) sqlite.exec("rollback");
  throw new SqliteDatabase.SqliteError(
    "database or disk is full",
    "SQLITE_FULL",
  );
}

/** Lists the other tables with a foreign key to one. */
function tablesReferringTo(sqlite: SqliteDatabase.Database, table: string) {
  const tables = sqlite
    .prepare("select name from sqlite_master where type = 'table'")
    .pluck()
    .all() as string[];
  return tables.filter((name) => {
    if (name === table) return false;
    const keys = sqlite.pragma(`foreign_key_list("${name}")`) as {
      table: string;
    }[];
    return keys.some((key) => key.table.toLowerCase() === table.toLowerCase());
  });
}

describe("migrateDatabase, on a full disk before v1.0.0", () => {
  // Kysely's own transaction hides the real error behind its failed rollback.
  it.each([
    ["outside a transaction", 'create table "media_roots"', "because"],
    ["inside one", 'create table "channels"', "most likely because"],
  ])("says the disk is full %s", async (_, start, words) => {
    const path = join(await createTemporaryDirectory(), "full.sqlite");

    await expect(
      migrateFile(path, (statement, _index, sqlite) => {
        if (!statement.startsWith(start)) return;
        // As a full disk can also change the data version by itself.
        if (sqlite.inTransaction) sqlite.exec("rollback");
        commitFromAnotherConnection(path, "pragma user_version = 1");
        failAsDiskFull(sqlite);
      }),
    ).rejects.toThrow(`${words} the disk is full`);
  });
});

/** Changes a database file from outside, as a second server would. */
function commitFromAnotherConnection(path: string, change: string) {
  const other = new SqliteDatabase(path);
  other.exec(change);
  other.close();
}

describe("migrateDatabase, beside a second server", () => {
  it("waits for the other server's upgrade, then has nothing to do", async () => {
    const { copy } = await databaseFrom1_0();
    const path = await copy("shared");
    const secondStatements: string[] = [];
    let second: Promise<void> | undefined;
    // A second server is not inside the first one's transaction.
    const outside = AsyncLocalStorage.snapshot();

    await migrateFile(path, (statement) => {
      // The first server holds the write lock from its first change.
      if (!/^alter table/i.test(statement)) return;
      second ??= outside(() =>
        migrateFile(path, (other) => {
          secondStatements.push(other);
        }),
      );
    });
    await second;

    const tries = secondStatements.filter((one) => /^begin/i.test(one));
    expect(tries.length).toBeGreaterThan(1);
    expect(
      secondStatements.filter(
        (one) => !/^\s*(select|with|pragma|begin|commit)\b/i.test(one),
      ),
    ).toEqual([]);
    const alone = await copy("alone");
    await migrateFile(alone);
    expect(readAll(path).schema).toEqual(readAll(alone).schema);
  });

  it("names the other server when that one made the change first", async () => {
    const path = join(await createTemporaryDirectory(), "shared.sqlite");

    await expect(
      migrateFile(path, (statement) => {
        if (!statement.startsWith('create table "media_roots"')) return;
        commitFromAnotherConnection(path, "create table media_roots (id text)");
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("another kraziTV server"),
      cause: { message: 'table "media_roots" already exists' },
    });
  });

  it("names the other server when a migration's own check finds its change", async () => {
    const path = join(await createTemporaryDirectory(), "shared.sqlite");

    await expect(
      migrateFile(path, (statement) => {
        if (!statement.startsWith('create table "media_roots"')) return;
        commitFromAnotherConnection(path, "create table media_roots (id text)");
        // As 019 and 034 do when the table they rebuild is already rebuilt.
        throw new Error("media_roots does not hold the expected definition");
      }),
    ).rejects.toThrow("another kraziTV server");
  });

  it("names the other server when it held the lock for too long", async () => {
    const { copy } = await databaseFrom1_0();

    await expect(
      migrateFile(await copy("locked"), (statement) => {
        if (!/^begin/i.test(statement)) return;
        throw new SqliteDatabase.SqliteError(
          "database is locked",
          "SQLITE_BUSY",
        );
      }),
    ).rejects.toThrow("another kraziTV server");
  });
});
