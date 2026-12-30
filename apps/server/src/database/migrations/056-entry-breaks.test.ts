import { type Insertable, type Kysely, sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  collectionFixture,
  itemFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  channelFixture,
  programmingBlockFixture,
  scheduleEntryFixture,
} from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { DatabaseSchema } from "../schema/database-schema.js";
import type { ScheduleBreakClipTable } from "../schema/schedule-break-clip-table.js";
import type { ScheduleEntryTable } from "../schema/schedule-entry-table.js";
import { entryBreaksMigration } from "./056-entry-breaks.js";

afterEach(cleanUpTestEnvironment);

const ENTRY: Insertable<ScheduleEntryTable> = {
  ...scheduleEntryFixture,
  programming_block_id: programmingBlockFixture.id,
};
const CLIP: Insertable<ScheduleBreakClipTable> = {
  schedule_entry_id: ENTRY.id,
  break_position: 0,
  position: 0,
  source_kind: "media_item",
  media_item_id: itemFixture.id,
  kind: "commercial",
  duration_ms: 30_000,
};

/** Opens a database with the fixture channel, catalog, and a generated block. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  await db.insertInto("media_collections").values(collectionFixture).execute();
  await db
    .insertInto("programming_blocks")
    .values(programmingBlockFixture)
    .execute();
  return db;
}

/** Adds the fixture entry with one empty break, for clips to go in. */
async function seededBreak() {
  const db = await seeded();
  await db.insertInto("schedule_entries").values(ENTRY).execute();
  await db
    .insertInto("schedule_entry_breaks")
    .values({ schedule_entry_id: ENTRY.id, position: 0, offset_ms: null })
    .execute();
  return db;
}

/** Reads the stored SQL of schedule_entries and of its indexes. */
async function readEntriesSql(db: Kysely<DatabaseSchema>) {
  const { rows } = await sql<{ type: string; sql: string }>`
    select type, sql from sqlite_master
    where tbl_name = 'schedule_entries' and sql is not null
    order by name`.execute(db);
  return {
    table: rows.find(({ type }) => type === "table")?.sql,
    indexes: rows.filter(({ type }) => type === "index"),
  };
}

describe("056_entry_breaks", () => {
  it("keeps every entry, its block, and every index, and changes only the end check", async () => {
    const db = await seeded();
    const legacy = db as Kysely<unknown>;
    await entryBreaksMigration.down?.(legacy);
    const { last_break_media_item_ids: _, ...oldEntry } = ENTRY;
    await db.insertInto("schedule_entries").values(oldEntry).execute();
    const before = await readEntriesSql(db);

    await entryBreaksMigration.up(legacy);

    await expect(
      db.selectFrom("schedule_entries").selectAll().execute(),
    ).resolves.toEqual([ENTRY]);
    const after = await readEntriesSql(db);
    expect(before.indexes).toHaveLength(7);
    expect(after.indexes).toEqual(before.indexes);
    // The upgrade tests cannot see a check go, so the whole statement is
    // compared here.
    expect(
      before.table?.split("ends_at = starts_at + duration_ms"),
    ).toHaveLength(2);
    expect(after.table).toBe(
      before.table
        ?.replace(
          "ends_at = starts_at + duration_ms",
          `typeof(ends_at) = 'integer'
            and ends_at between 1 and 9007199254740991
            and ends_at > starts_at`,
        )
        .replace(
          '"updated_at" integer not null,',
          '"updated_at" integer not null, last_break_media_item_ids text,',
        ),
    );
  });

  it("still clears a deleted block from its entries", async () => {
    const db = await seededBreak();

    await db.deleteFrom("programming_blocks").execute();

    await expect(
      db
        .selectFrom("schedule_entries")
        .select("programming_block_id")
        .execute(),
    ).resolves.toEqual([{ programming_block_id: null }]);
  });

  it.each([
    ["after its media", 5_000],
    ["before its media, at a cut", 500],
  ])("stores an entry ending %s", async (_, lengthMs) => {
    const db = await seeded();
    const ends_at = ENTRY.starts_at + lengthMs;

    await db
      .insertInto("schedule_entries")
      .values({ ...ENTRY, duration_ms: 1_000, ends_at })
      .execute();

    await expect(
      db.selectFrom("schedule_entries").select("ends_at").execute(),
    ).resolves.toEqual([{ ends_at }]);
  });

  it.each<[string, unknown]>([
    ["at its start", 2_000],
    ["before its start", 1_999],
    ["at a fraction", 2_500.5],
    ["at a text", "later"],
    ["past what reads back exactly", 2 ** 60],
  ])("refuses an entry ending %s", async (_, endsAt) => {
    const db = await seeded();

    await expect(
      db
        .insertInto("schedule_entries")
        .values({
          ...ENTRY,
          starts_at: 2_000,
          duration_ms: 1_000,
          ends_at: endsAt as number,
        })
        .execute(),
    ).rejects.toThrow(/CHECK constraint/);
  });

  it.each<[string, Partial<typeof CLIP>]>([
    ["of no length", { duration_ms: 0 }],
    ["of an unknown kind", { kind: "show" as "promo" }],
    ["from an unknown source", { source_kind: "url" as "generated" }],
    ["generated from a file", { source_kind: "generated" }],
  ])("refuses a clip %s", async (_, change) => {
    const db = await seededBreak();

    await expect(
      db
        .insertInto("schedule_break_clips")
        .values({ ...CLIP, ...change })
        .execute(),
    ).rejects.toThrow(/CHECK constraint/);
  });

  it("holds a clip's file, and drops breaks and clips with their entry but not its progress", async () => {
    const db = await seededBreak();
    await db
      .insertInto("schedule_break_clips")
      .values([
        CLIP,
        {
          ...CLIP,
          position: 1,
          source_kind: "generated",
          media_item_id: null,
        },
      ])
      .execute();
    await db
      .insertInto("channel_clip_progress")
      .values({
        channel_id: channelFixture.id,
        cycle_key: "commercial",
        sequence_number: ENTRY.sequence_number,
        progress: "{}",
      })
      .execute();
    await db
      .updateTable("schedule_entries")
      .set({ media_collection_id: null })
      .execute();
    await expect(db.deleteFrom("media_items").execute()).rejects.toThrow(
      /FOREIGN KEY constraint/,
    );

    await db.deleteFrom("schedule_entries").execute();

    const count = async (
      table:
        | "schedule_entry_breaks"
        | "schedule_break_clips"
        | "channel_clip_progress",
    ) => (await db.selectFrom(table).selectAll().execute()).length;
    await expect(count("schedule_entry_breaks")).resolves.toBe(0);
    await expect(count("schedule_break_clips")).resolves.toBe(0);
    await expect(count("channel_clip_progress")).resolves.toBe(1);
    await db.deleteFrom("channels").execute();
    await expect(count("channel_clip_progress")).resolves.toBe(0);
  });
});
