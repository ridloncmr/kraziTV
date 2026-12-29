import { copyFile, mkdir } from "node:fs/promises";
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

/** Kysely's own statement, run after each migration to record it as applied. */
const RECORDS_A_MIGRATION = /^insert into "kysely_migration" /;

/**
 * Migrates a database file and returns the statements it ran and the schema it
 * left. From the first statement `stopsBefore` picks, every later one fails
 * too, even a rollback, as when the server is killed there.
 */
async function migrateFile(
  path: string,
  stopsBefore: (statement: string, index: number) => boolean = () => false,
) {
  const sqlite = new SqliteDatabase(path);
  sqlite.pragma("foreign_keys = ON");
  // Nothing here outlives the test, so waiting for the disk only slows it.
  sqlite.pragma("synchronous = OFF");
  const prepare = sqlite.prepare.bind(sqlite);
  const statements: string[] = [];
  let stopped = false;
  sqlite.prepare = (statement: string) => {
    stopped ||= stopsBefore(statement, statements.length);
    if (stopped) throw new Error("The server was stopped");
    statements.push(statement);
    return prepare(statement);
  };
  const db = new Kysely<DatabaseSchema>({
    dialect: new SqliteDialect({ database: sqlite }),
  });

  try {
    await migrateDatabase(db).catch((error: unknown) => {
      if (!stopped) throw error;
    });
    const schema = prepare(
      "select type, name, sql from sqlite_master order by type, name",
    ).all();
    return { statements, schema };
  } finally {
    await db.destroy();
  }
}

describe("migrateDatabase", () => {
  // Covers every migration after 043 without naming it: a new one that changes
  // the schema in two statements fails here until it opens a transaction.
  // Earlier ones have run on owners' servers and can no longer change. Not
  // covered: a stop after a migration commits but before Kysely records it.
  it("starts again after being stopped partway through any migration since 044", async () => {
    const directory = await createTemporaryDirectory();
    const at043 = join(directory, "043.sqlite");
    let recorded = 0;
    await migrateFile(at043, (statement) => {
      if (recorded === 43) return true;
      if (RECORDS_A_MIGRATION.test(statement)) recorded += 1;
      return false;
    });
    const complete = join(directory, "complete.sqlite");
    await copyFile(at043, complete);
    const { statements, schema } = await migrateFile(complete);

    const failures: string[] = [];
    await mkdir(join(directory, "stopped"));
    for (const [stop, statement] of statements.entries()) {
      if (RECORDS_A_MIGRATION.test(statement)) continue;
      const path = join(directory, "stopped", `${stop}.sqlite`);
      await copyFile(at043, path);
      await migrateFile(path, (_, index) => index === stop);
      try {
        expect((await migrateFile(path)).schema).toEqual(schema);
      } catch (error) {
        failures.push(`Stopped before ${statement}: ${String(error)}`);
      }
    }

    expect(statements.filter((s) => RECORDS_A_MIGRATION.test(s))).not.toEqual(
      [],
    );
    expect(failures).toEqual([]);
  });
});
