import { copyFile, readFile } from "node:fs/promises";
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

/** Changes nothing in the file, so failing here equals failing at the next one. */
const ONLY_READS_OR_SETS = /^\s*(select|pragma)\b/i;

/** Sees each statement before it is prepared, and may throw in its place. */
type Interrupt = (
  statement: string,
  index: number,
  sqlite: SqliteDatabase.Database,
) => void;

/** Opens a database file whose every statement passes `interrupt` first. */
function openInterrupted(path: string, interrupt: Interrupt) {
  const sqlite = new SqliteDatabase(path);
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
  const db = new Kysely<DatabaseSchema>({
    dialect: new SqliteDialect({ database: sqlite }),
  });
  return { db, prepare };
}

/**
 * Applies only the next migration to a database file. Returns whether there
 * was one, the statements it ran, and the schema it left.
 */
async function migrateNext(
  path: string,
  interrupt: Interrupt = () => undefined,
) {
  const statements: string[] = [];
  let applied = false;
  const { db, prepare } = openInterrupted(path, (statement, index, sqlite) => {
    if (applied) throw new Error("The next migration is not wanted");
    interrupt(statement, index, sqlite);
    statements.push(statement);
    applied = RECORDS_A_MIGRATION.test(statement);
  });

  try {
    await migrateDatabase(db).catch((error: unknown) => {
      if (!applied) throw error;
    });
    const schema = prepare(
      "select type, name, sql from sqlite_master order by type, name",
    ).all();
    return { applied, statements, schema };
  } finally {
    await db.destroy();
  }
}

/**
 * Upgrades a database from v1.0.0 one migration at a time, keeping the file as
 * it was before each. A test then repeats only the migration it interrupts, so
 * its time grows with the number of statements and no faster.
 */
async function upgradeFrom1_0() {
  const directory = await createTemporaryDirectory();
  let before = join(directory, "v1.0.0.sqlite");
  for (let number = 1; number <= LAST_IN_1_0; number += 1) {
    await migrateNext(before);
  }
  addMedia(before);

  const migrations = [];
  for (;;) {
    const name: string = `${LAST_IN_1_0 + migrations.length + 1}`;
    const after = join(directory, `${name}.sqlite`);
    await copyFile(before, after);
    const { applied, statements, schema } = await migrateNext(after);
    if (!applied) break;
    const original = before;
    const copy = async (stop: number) => {
      const path = join(directory, `${name}-${stop}.sqlite`);
      await copyFile(original, path);
      return path;
    };
    const contents = await readFile(original);
    migrations.push({ name, copy, contents, statements, schema });
    before = after;
  }
  // Without this, a run that applied nothing would pass every test below.
  expect(migrations.length).toBeGreaterThan(0);
  return migrations;
}

/** Adds two roots and two files, so a loop over either makes two changes. */
function addMedia(path: string) {
  const sqlite = new SqliteDatabase(path);
  sqlite.exec(`
    insert into media_roots (id, path, path_key, enabled, created_at, updated_at)
    values
      ('root', '/media', '/media', 1, 0, 0),
      ('other', '/other', '/other', 1, 0, 0);
    insert into media_items (id, media_root_id, path, path_key, title,
      duration_ms, has_audio, has_video, status, created_at, updated_at,
      last_seen_at)
    values
      ('a', 'root', '/media/a.mkv', '/media/a.mkv', 'A', 1000, 1, 1,
        'available', 0, 0, 0),
      ('b', 'root', '/media/b.mkv', '/media/b.mkv', 'B', 2000, 1, 1,
        'available', 0, 0, 0);
  `);
  sqlite.close();
}

// These cover every migration v1.0.0 did not ship, without naming one, so a new
// one is covered as it is added. Give it one `runImmediateTransaction`. One that
// must turn foreign keys off does so around that transaction, as 019 does.
describe("migrateDatabase, upgrading from v1.0.0", () => {
  // Not covered: a stop after a migration commits but before Kysely records it,
  // which no transaction inside the migration can prevent.
  it("starts again after being stopped partway through a migration", async () => {
    const failures: string[] = [];
    for (const migration of await upgradeFrom1_0()) {
      for (const [stop, statement] of migration.statements.entries()) {
        if (RECORDS_A_MIGRATION.test(statement)) continue;
        if (ONLY_READS_OR_SETS.test(statement)) continue;
        const path = await migration.copy(stop);
        // Every later statement fails too, even a rollback, as after a kill.
        await expect(
          migrateNext(path, (_, index) => {
            if (index >= stop) throw new Error("The server was stopped");
          }),
        ).rejects.toThrow();
        // Starting from the very file the whole migration ran on proves nothing
        // new, and most stops leave it so.
        if (migration.contents.equals(await readFile(path))) continue;
        try {
          const { schema } = await migrateNext(path);
          expect(schema).toEqual(migration.schema);
        } catch (error) {
          failures.push(
            `${migration.name} stopped before ${statement}: ${String(error)}`,
          );
        }
      }
    }

    expect(failures).toEqual([]);
  });

  // The test above compares only the schema, so it cannot see rows changed
  // twice. This reads the statements instead. It still misses a write that
  // starts with `with`, which it takes for a read, and a loop over rows
  // `addMedia` does not add.
  it("makes all of a migration's changes in one transaction", async () => {
    const failures: string[] = [];
    for (const { name, statements } of await upgradeFrom1_0()) {
      let inTransaction = false;
      let changes = 0;
      for (const statement of statements) {
        if (RECORDS_A_MIGRATION.test(statement)) continue;
        if (/^commit/i.test(statement)) inTransaction = false;
        else if (
          !inTransaction &&
          !ONLY_READS_OR_SETS.test(statement) &&
          !/^\s*with\b/i.test(statement)
        ) {
          inTransaction = /^begin/i.test(statement);
          changes += 1;
          if (changes > 1) failures.push(`${name}: ${statement}`);
        }
      }
    }

    expect(failures).toEqual([]);
  });

  // SQLite can end the transaction itself when the disk fills. Kysely's own
  // transaction then fails to roll back and reports that instead.
  it("says the disk is full when it fills during a migration", async () => {
    const failures: string[] = [];
    for (const migration of await upgradeFrom1_0()) {
      for (const [stop, statement] of migration.statements.entries()) {
        if (ONLY_READS_OR_SETS.test(statement)) continue;
        const error: unknown = await migrateNext(
          await migration.copy(stop),
          (_, index, sqlite) => {
            if (index !== stop) return;
            if (sqlite.inTransaction) sqlite.exec("rollback");
            throw new SqliteDatabase.SqliteError(
              "database or disk is full",
              "SQLITE_FULL",
            );
          },
        ).catch((thrown: unknown) => thrown);
        if (!String(error).includes("database or disk is full")) {
          failures.push(
            `${migration.name} full at ${statement}: ${String(error)}`,
          );
        }
      }
    }

    expect(failures).toEqual([]);
  });
});

/** Creates the first migration's table, as a second server would. */
function commitFromAnotherConnection(path: string) {
  const other = new SqliteDatabase(path);
  other.exec("create table media_roots (id text)");
  other.close();
}

describe("migrateDatabase, beside a second server", () => {
  it("names the other server when that one made the change first", async () => {
    const path = join(await createTemporaryDirectory(), "shared.sqlite");
    const { db } = openInterrupted(path, (statement) => {
      if (!statement.startsWith('create table "media_roots"')) return;
      commitFromAnotherConnection(path);
    });

    try {
      await expect(migrateDatabase(db)).rejects.toMatchObject({
        message: expect.stringContaining("another kraziTV server"),
        cause: { message: 'table "media_roots" already exists' },
      });
    } finally {
      await db.destroy();
    }
  });

  it("names the other server when a migration's own check finds its change", async () => {
    const path = join(await createTemporaryDirectory(), "shared.sqlite");
    const { db } = openInterrupted(path, (statement) => {
      if (!statement.startsWith('create table "media_roots"')) return;
      commitFromAnotherConnection(path);
      // As 019 and 034 do when the table they rebuild is already rebuilt.
      throw new Error("media_roots does not hold the expected definition");
    });

    try {
      await expect(migrateDatabase(db)).rejects.toThrow(
        "another kraziTV server",
      );
    } finally {
      await db.destroy();
    }
  });

  // Filling the disk partway through a large transaction changes SQLite's data
  // version, with no second server. The commit here stands in for that.
  it("still says the disk is full when the data version changed", async () => {
    const path = join(await createTemporaryDirectory(), "full.sqlite");
    const { db } = openInterrupted(path, (statement) => {
      if (!statement.startsWith('create table "media_roots"')) return;
      commitFromAnotherConnection(path);
      throw new SqliteDatabase.SqliteError(
        "database or disk is full",
        "SQLITE_FULL",
      );
    });

    try {
      await expect(migrateDatabase(db)).rejects.toThrow(
        "database or disk is full",
      );
    } finally {
      await db.destroy();
    }
  });

  it("names the other server when it held the lock for too long", async () => {
    const path = join(await createTemporaryDirectory(), "shared.sqlite");
    const { db } = openInterrupted(path, (statement) => {
      if (!RECORDS_A_MIGRATION.test(statement)) return;
      throw new SqliteDatabase.SqliteError("database is locked", "SQLITE_BUSY");
    });

    try {
      await expect(migrateDatabase(db)).rejects.toThrow(
        "another kraziTV server",
      );
    } finally {
      await db.destroy();
    }
  });
});
