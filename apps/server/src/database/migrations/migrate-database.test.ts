import { AsyncLocalStorage } from "node:async_hooks";
import { copyFile, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import SqliteDatabase from "better-sqlite3";
import { Kysely, SqliteDialect } from "kysely";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
} from "../../testing/test-environment.js";
import {
  LAST_IN_1_0,
  ROWS_ADDED_AFTER,
  ROWS_CHANGED_ON_PURPOSE,
  type UpgradedRow,
} from "../../testing/upgrade-rows.js";
import type { DatabaseSchema } from "../schema/database-schema.js";
import { migrateDatabase } from "./migrate-database.js";

afterEach(cleanUpTestEnvironment);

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
      rows: sqlite.prepare(`select * from "${name}"`).all() as UpgradedRow[],
    }));
  sqlite.close();
  return { schema, rows };
}

/**
 * Lists what a table rebuild can forget: columns with their type, `not null`,
 * and default, foreign keys, and indexes with their columns, which is all that
 * tells one made for a primary key or a unique constraint from another.
 * Its check constraints are left out, since rebuilding one is how they change.
 */
function schemaParts(path: string) {
  const sqlite = new SqliteDatabase(path);
  const parts = sqlite
    .prepare(
      `select 'column ' || t.name || '.' || c.name || ' ' || c.type
          || ' notnull ' || c."notnull"
          || ' default ' || coalesce(c.dflt_value, 'none')
        from sqlite_master t, pragma_table_info(t.name) c
        where t.type = 'table'
      union all
      select 'foreign key ' || t.name || '.' || k."from" || ' to ' || k."table"
          || ' on delete ' || k.on_delete
        from sqlite_master t, pragma_foreign_key_list(t.name) k
        where t.type = 'table'
      union all
      select 'index columns ' || t.name || '.' || i.name
          || ' unique ' || i."unique" || ' on '
          || (select group_concat(name, ', ')
                from (select name from pragma_index_info(i.name) order by seqno))
        from sqlite_master t, pragma_index_list(t.name) i
        where t.type = 'table'
      union all
      select type || ' ' || name || ' ' || coalesce(sql, '')
        from sqlite_master where type <> 'table'`,
    )
    .pluck()
    .all() as string[];
  sqlite.close();
  return parts;
}

it.each([
  ["a primary key", "primary key (root, path)", "primary key (root, path_key)"],
  [
    "a key in another order",
    "primary key (root, path)",
    "primary key (path, root)",
  ],
  ["a unique constraint", "unique (path)", "unique (path_key)"],
])("tells %s on other columns apart", async (_, before, after) => {
  const directory = await createTemporaryDirectory();
  const partsWith = (constraint: string, name: string) => {
    const path = join(directory, name);
    const sqlite = new SqliteDatabase(path);
    sqlite.exec(
      `create table folders (root text, path text, path_key text, ${constraint})`,
    );
    sqlite.close();
    return schemaParts(path);
  };

  expect(partsWith(after, "after")).not.toEqual(partsWith(before, "before"));
});

/** Lists the columns that hold nothing but their default in every row. */
function columnsWithoutData(path: string) {
  const sqlite = new SqliteDatabase(path);
  const columns = sqlite
    .prepare(
      `select t.name as "table", c.name, coalesce(c.dflt_value, 'null') as preset
      from sqlite_master t, pragma_table_info(t.name) c
      where t.type = 'table' and t.name not like 'kysely_%'`,
    )
    .all() as { table: string; name: string; preset: string }[];
  const without = columns.filter(
    ({ table, name, preset }) =>
      sqlite
        .prepare(`select 1 from "${table}" where "${name}" is not (${preset})`)
        .get() === undefined,
  );
  sqlite.close();
  return without.map(({ table, name }) => `${table}.${name}`);
}

/** Gives what upgrading must make of a row from one version's database. */
function upgradedRow(table: string, row: UpgradedRow, version: number) {
  let upgraded: UpgradedRow | undefined = row;
  // Numeric keys come in ascending order, as the migrations run.
  for (const [number, change] of Object.entries(ROWS_CHANGED_ON_PURPOSE)) {
    if (upgraded === undefined) break;
    if (Number(number) > version) upgraded = change(table, upgraded);
  }
  return upgraded;
}

/**
 * Adds a version's rows, and dates every migration to a time no test runs at,
 * so one that was undone and applied again shows.
 */
function addRows(path: string, version: number) {
  const sqlite = new SqliteDatabase(path);
  sqlite.pragma("foreign_keys = ON");
  // As in openInterrupted: a busy disk could take seconds over these rows.
  sqlite.pragma("synchronous = OFF");
  sqlite.exec(ROWS_ADDED_AFTER[version] ?? "");
  sqlite.exec(
    "update kysely_migration set timestamp = '2026-01-01T00:00:00.000Z'",
  );
  sqlite.close();
}

/** A v1.0.0 database file's bytes, made once because every test only copies it. */
let bytesOf1_0: Buffer;

/** The statements that upgrade a v1.0.0 database, in order. */
let statements: string[];

beforeAll(async () => {
  const path = join(await createTemporaryDirectory(), "v1.0.0.sqlite");
  await applyMigrations(path, 1, 1);
  addRows(path, 1);
  await applyMigrations(path, 2, LAST_IN_1_0);
  addRows(path, LAST_IN_1_0);
  bytesOf1_0 = await readFile(path);

  statements = [];
  await migrateFile(path, (statement) => {
    statements.push(statement);
  });
  expect(statements.some((one) => RECORDS_A_MIGRATION.test(one))).toBe(true);
});

/** Gives one test its own directory to copy the v1.0.0 database into. */
async function databaseFrom1_0() {
  const directory = await createTemporaryDirectory();
  return async (name: string | number) => {
    const path = join(directory, `${name}.sqlite`);
    await writeFile(path, bytesOf1_0);
    return path;
  };
}

/**
 * How many tests share the full disks. Each one repeats the upgrade up to its
 * statement, so their time grows with the square of the number of statements.
 */
const FULL_DISK_SHARES = 4;

// These cover every migration v1.0.0 did not ship, without naming one, so a new
// one is covered as it is added. `migrateDatabase` says how to write one.
describe("migrateDatabase, upgrading from v1.0.0", () => {
  // A database already at the newest version is the last one here.
  it("keeps every row of a database that any later version made", async () => {
    const copy = await databaseFrom1_0();
    const whole = await copy("alone");
    await migrateFile(whole);
    const { schema } = readAll(whole);
    const next = await copy("next");

    let version = LAST_IN_1_0;
    for (;;) {
      const path = `${next}-${version}`;
      await copyFile(next, path);
      const before = readAll(path);
      const partsBefore = schemaParts(path);
      expect(
        columnsWithoutData(path),
        `Version ${version} has columns without data. Add rows to upgrade-rows.ts`,
      ).toEqual([]);
      await migrateFile(path);

      const after = readAll(path);
      expect(after.schema).toEqual(schema);
      const parts = new Set(schemaParts(path));
      expect(
        partsBefore.filter((part) => !parts.has(part)),
        `lost from version ${version}`,
      ).toEqual([]);
      // Migrations may add columns, tables, and rows, and take one away only on
      // purpose.
      for (const { table, rows } of before.rows) {
        const rowsAfter =
          after.rows.find((other) => other.table === table)?.rows ?? [];
        for (const row of rows) {
          if (upgradedRow(table, row, version) !== undefined) continue;
          expect(
            rowsAfter,
            `${table} from version ${version} keeps a row meant to go`,
          ).not.toContainEqual(expect.objectContaining(row));
        }
        expect(rowsAfter, `${table} from version ${version}`).toEqual(
          expect.arrayContaining(
            rows
              .map((row) => upgradedRow(table, row, version))
              .filter((row) => row !== undefined)
              .map((row) => expect.objectContaining(row) as unknown),
          ),
        );
      }
      version += 1;
      if (!(await applyMigrations(next, version, version))) break;
      addRows(next, version);
    }
    expect(version).toBeGreaterThan(LAST_IN_1_0 + 1);
  });

  // The test above leaves out check constraints, and 056 rebuilds a table to
  // change one. Version 55 is made here by itself, so nothing 056 drops can be
  // missing from both sides.
  it("changes only the end check of schedule_entries in 056, and adds a column", async () => {
    const copy = await databaseFrom1_0();
    const path = await copy("entries");
    const entriesSql = () =>
      readAll(path).schema.find(({ name }) => name === "schedule_entries")?.sql;
    await applyMigrations(path, LAST_IN_1_0 + 1, 55);
    const before = entriesSql();
    const oldCheck = "ends_at = starts_at + duration_ms";
    const lastColumn = '"updated_at" integer not null,';
    expect(before?.split(oldCheck)).toHaveLength(2);
    expect(before?.split(lastColumn)).toHaveLength(2);

    await applyMigrations(path, 56, 56);

    expect(entriesSql()).toBe(
      before
        ?.replace(
          oldCheck,
          `typeof(ends_at) = 'integer'
            and ends_at between 1 and 9007199254740991
            and ends_at > starts_at`,
        )
        .replace(lastColumn, `${lastColumn} last_break_media_item_ids text,`),
    );
  });

  // A stopped server leaves only what it had committed, and a second connection
  // reads exactly that, so one upgrade shows what every stop would leave.
  it("changes nothing when it is stopped before any statement", async () => {
    const copy = await databaseFrom1_0();
    const path = await copy("watched");
    const before = readAll(path);
    const seen: string[] = [];

    await migrateFile(path, (statement) => {
      expect(readAll(path), `stopped before ${statement}`).toEqual(before);
      seen.push(statement);
    });

    expect(seen).toEqual(statements);
    expect(readAll(path)).not.toEqual(before);
  });

  it("undoes the whole upgrade when it is stopped before the commit", async () => {
    const copy = await databaseFrom1_0();
    const path = await copy("stopped");
    const before = readAll(path);
    const commit = statements.findLastIndex((one) => /^commit/i.test(one));
    expect(commit).toBeGreaterThan(0);

    // Every later statement fails too, even a rollback, as after a kill.
    await expect(
      migrateFile(path, (_, index) => {
        if (index >= commit) throw new Error("The server was stopped");
      }),
    ).rejects.toThrow();
    expect(readAll(path)).toEqual(before);
  });

  // SQLite can end the transaction itself when the disk fills.
  it.each(Array.from({ length: FULL_DISK_SHARES }, (_, share) => share))(
    `changes nothing and says so when the disk fills, share %i of ${FULL_DISK_SHARES}`,
    async (share) => {
      const copy = await databaseFrom1_0();
      const before = readAll(await copy("before"));

      for (const [stop, statement] of statements.entries()) {
        if (stop % FULL_DISK_SHARES !== share) continue;
        const path = await copy(stop);
        await expect(
          migrateFile(path, (_, index, sqlite) => {
            if (index === stop) failAsDiskFull(sqlite);
          }),
          `full at ${statement}`,
        ).rejects.toThrow("because the disk is full");
        expect(readAll(path), `full at ${statement}`).toEqual(before);
      }
    },
  );

  it("says the disk is full when SQLite cannot grow its shared memory", async () => {
    const copy = await databaseFrom1_0();

    await expect(
      migrateFile(await copy("nearly-full"), () => {
        throw new SqliteDatabase.SqliteError(
          "disk I/O error",
          "SQLITE_IOERR_SHMSIZE",
        );
      }),
    ).rejects.toThrow("because the disk is full");
  });

  // Kysely's own order check compares these times, and would refuse every start
  // after an upgrade made under a clock that was behind.
  it("starts again after an upgrade with the clock set back", async () => {
    const copy = await databaseFrom1_0();
    const path = await copy("clock");
    changeFile(path, "update kysely_migration set timestamp = '2999-01-01'");

    await migrateFile(path);
    const upgraded = readAll(path);

    await migrateFile(path);
    expect(readAll(path)).toEqual(upgraded);
  });

  it.each([
    [
      "a record is missing before a later one",
      "delete from kysely_migration where name like '038%'",
      "038_source_facts before it is not",
    ],
    [
      "a newer version made it",
      "insert into kysely_migration values ('999_future', '2026-01-01')",
      "999_future is missing",
    ],
  ])("refuses a database when %s", async (_, damage, words) => {
    const copy = await databaseFrom1_0();
    const path = await copy("refused");
    await migrateFile(path);
    changeFile(path, damage);
    const before = readAll(path);

    await expect(migrateFile(path)).rejects.toThrow(words);
    expect(readAll(path)).toEqual(before);
  });

  // Foreign keys stay on inside a transaction, so dropping a table deletes or
  // clears the rows that refer to it, and turning them off does nothing.
  it("drops no table that another refers to", async () => {
    const copy = await databaseFrom1_0();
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
        changeFile(path, "pragma user_version = 1");
        failAsDiskFull(sqlite);
      }),
    ).rejects.toThrow(`${words} the disk is full`);
  });
});

/** Changes a database file from outside, as a second server would. */
function changeFile(path: string, statement: string) {
  const other = new SqliteDatabase(path);
  other.exec(statement);
  other.close();
}

describe("migrateDatabase, beside a second server", () => {
  it("waits for the other server's upgrade, then has nothing to do", async () => {
    const copy = await databaseFrom1_0();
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

  it("does not wait for a write lock when nothing is pending", async () => {
    const copy = await databaseFrom1_0();
    const path = await copy("current");
    await migrateFile(path);
    const other = new SqliteDatabase(path);
    other.exec("begin immediate");

    try {
      await expect(migrateFile(path)).resolves.toBeUndefined();
    } finally {
      other.close();
    }
  });

  it("names the other server when that one made the change first", async () => {
    const path = join(await createTemporaryDirectory(), "shared.sqlite");

    await expect(
      migrateFile(path, (statement) => {
        if (!statement.startsWith('create table "media_roots"')) return;
        changeFile(path, "create table media_roots (id text)");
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
        changeFile(path, "create table media_roots (id text)");
        // As 019 and 034 do when the table they rebuild is already rebuilt.
        throw new Error("media_roots does not hold the expected definition");
      }),
    ).rejects.toThrow("another kraziTV server");
  });

  it("names the other server when it held the lock for too long", async () => {
    const copy = await databaseFrom1_0();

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
