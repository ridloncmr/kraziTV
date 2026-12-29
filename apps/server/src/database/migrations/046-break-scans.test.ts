import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { itemFixture, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { breakScansMigration } from "./046-break-scans.js";

afterEach(cleanUpTestEnvironment);

const TABLES = [
  "media_break_scans",
  "media_break_candidates",
  "media_break_requests",
] as const;

/** Opens a migrated database holding one item with a row in each table. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  await db
    .insertInto("media_break_scans")
    .values({ media_item_id: itemFixture.id, state: "unchecked" })
    .execute();
  await db
    .insertInto("media_break_candidates")
    .values({
      media_item_id: itemFixture.id,
      position: 0,
      instant_ms: 600_000,
      black_ms: 0,
      silence_ms: 800,
    })
    .execute();
  await db
    .insertInto("media_break_requests")
    .values({
      media_item_id: itemFixture.id,
      goes_first: 1,
      runs_while_paused: 1,
      includes_chapter_marks: 1,
      requested_at: 0,
    })
    .execute();
  return db;
}

describe("046_break_scans", () => {
  it("drops only its tables on down and makes them empty on up", async () => {
    const db = await seeded();
    const legacy = db as Kysely<unknown>;

    await breakScansMigration.down?.(legacy);
    await breakScansMigration.up(legacy);

    await expect(
      db.selectFrom("media_items").selectAll().execute(),
    ).resolves.toEqual([itemFixture]);
    for (const table of TABLES) {
      await expect(db.selectFrom(table).selectAll().execute()).resolves.toEqual(
        [],
      );
    }
  });

  it("starts an item with no tries and no owner's choice", async () => {
    const db = await seeded();

    await expect(
      db
        .selectFrom("media_break_scans")
        .select(["tries", "no_breaks"])
        .execute(),
    ).resolves.toEqual([{ tries: 0, no_breaks: 0 }]);
  });

  it.each([
    { state: "checked" },
    { state: "failed" },
    { failure_reason: "FFmpeg failed" },
    { tries: -1 },
    { no_breaks: 2 },
  ] as const)("refuses the scan row change %o", async (change) => {
    const db = await seeded();

    await expect(
      db.updateTable("media_break_scans").set(change).execute(),
    ).rejects.toThrow(/CHECK constraint/);
  });

  it("deletes every row of an item when a purge deletes the item", async () => {
    const db = await seeded();

    await db.deleteFrom("media_items").execute();

    for (const table of TABLES) {
      await expect(db.selectFrom(table).selectAll().execute()).resolves.toEqual(
        [],
      );
    }
  });
});
