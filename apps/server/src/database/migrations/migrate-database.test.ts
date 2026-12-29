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

/** How a migration that rebuilds a table ends, once its transaction is over. */
const TURNS_FOREIGN_KEYS_ON = /^pragma foreign_keys = on$/i;

/**
 * Migrates a database file and returns the statements it ran and the schema it
 * left. `interrupt` sees each statement before it is prepared and may throw in
 * its place, as SQLite does when a statement fails.
 */
async function migrateFile(
  path: string,
  interrupt: (
    statement: string,
    index: number,
    sqlite: SqliteDatabase.Database,
  ) => void = () => undefined,
) {
  const sqlite = new SqliteDatabase(path);
  sqlite.pragma("foreign_keys = ON");
  // Nothing here outlives the test, so waiting for the disk only slows it.
  sqlite.pragma("synchronous = OFF");
  const prepare = sqlite.prepare.bind(sqlite);
  const statements: string[] = [];
  sqlite.prepare = (statement: string) => {
    statements.push(statement);
    interrupt(statement, statements.length - 1, sqlite);
    return prepare(statement);
  };
  const db = new Kysely<DatabaseSchema>({
    dialect: new SqliteDialect({ database: sqlite }),
  });

  try {
    await migrateDatabase(db);
    const schema = prepare(
      "select type, name, sql from sqlite_master order by type, name",
    ).all();
    return { statements, schema };
  } finally {
    await db.destroy();
  }
}

/**
 * Makes a database as v1.0.0 left it, and the statements and schema of its
 * upgrade. `copy` gives a test its own file to interrupt.
 */
async function databaseAt1_0() {
  const directory = await createTemporaryDirectory();
  const original = join(directory, "original.sqlite");
  let recorded = 0;
  await expect(
    migrateFile(original, (statement) => {
      if (recorded === LAST_IN_1_0) throw new Error("Reached v1.0.0");
      if (RECORDS_A_MIGRATION.test(statement)) recorded += 1;
    }),
  ).rejects.toThrow("Reached v1.0.0");
  const copy = async (name: string) => {
    const path = join(directory, `${name}.sqlite`);
    await copyFile(original, path);
    return path;
  };
  const { statements, schema } = await migrateFile(await copy("complete"));
  // Without this, a run that applied nothing would pass every test below.
  expect(statements.some((s) => RECORDS_A_MIGRATION.test(s))).toBe(true);
  return { copy, statements, schema };
}

// These cover every migration v1.0.0 did not ship, without naming one, so a new
// one is covered as it is added. Give it one `runImmediateTransaction`. One that
// must turn foreign keys off does so around that transaction, as 019 does.
describe("migrateDatabase", () => {
  // Not covered: a stop after a migration commits but before Kysely records it,
  // which no transaction inside the migration can prevent. Turning foreign keys
  // back on falls in that same moment, so both stops are skipped.
  it("starts again after being stopped partway through a migration", async () => {
    const { copy, statements, schema } = await databaseAt1_0();

    const failures: string[] = [];
    for (const [stop, statement] of statements.entries()) {
      if (RECORDS_A_MIGRATION.test(statement)) continue;
      if (TURNS_FOREIGN_KEYS_ON.test(statement)) continue;
      const path = await copy(`stopped-${stop}`);
      // Every later statement fails too, even a rollback, as after a kill.
      await expect(
        migrateFile(path, (_, index) => {
          if (index >= stop) throw new Error("The server was stopped");
        }),
      ).rejects.toThrow();
      try {
        expect((await migrateFile(path)).schema).toEqual(schema);
      } catch (error) {
        failures.push(`Stopped before ${statement}: ${String(error)}`);
      }
    }

    expect(failures).toEqual([]);
  });

  // The test above compares only the schema, so it cannot see rows changed
  // twice. This reads the statements instead. It still misses a write that
  // starts with `with`, which it takes for a read.
  it("makes all of a migration's changes in one transaction", async () => {
    const { statements } = await databaseAt1_0();

    const failures: string[] = [];
    let inTransaction = false;
    let changes = 0;
    for (const statement of statements) {
      if (RECORDS_A_MIGRATION.test(statement)) changes = 0;
      else if (/^commit/i.test(statement)) inTransaction = false;
      else if (
        !inTransaction &&
        !/^\s*(pragma|select|with)\b/i.test(statement)
      ) {
        inTransaction = /^begin/i.test(statement);
        changes += 1;
        if (changes > 1) failures.push(statement);
      }
    }

    expect(failures).toEqual([]);
  });

  // SQLite can end the transaction itself when the disk fills. Kysely's own
  // transaction then fails to roll back and reports that instead.
  it("says the disk is full when it fills during a migration", async () => {
    const { copy, statements } = await databaseAt1_0();

    const failures: string[] = [];
    for (const [stop, statement] of statements.entries()) {
      const path = await copy(`full-${stop}`);
      const error: unknown = await migrateFile(path, (_, index, sqlite) => {
        if (index !== stop) return;
        if (sqlite.inTransaction) sqlite.exec("rollback");
        throw new SqliteDatabase.SqliteError(
          "database or disk is full",
          "SQLITE_FULL",
        );
      }).catch((thrown: unknown) => thrown);
      if (!String(error).includes("database or disk is full")) {
        failures.push(`Full at ${statement}: ${String(error)}`);
      }
    }

    expect(failures).toEqual([]);
  });
});
