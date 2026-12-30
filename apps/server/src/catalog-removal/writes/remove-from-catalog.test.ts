import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { replaceBucket } from "../../testing/bucket-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { clipTypeWriter } from "../../testing/clip-type-writer.js";
import { countQueries } from "../../testing/query-counter.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { removeFromCatalog } from "./remove-from-catalog.js";

afterEach(cleanUpTestEnvironment);

const LATER = FIXTURE_TIME + 5_000;

// Seeds items a-e and three collections. Membership order differs from item
// IDs, so a compaction that sorts by ID instead of position fails.
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await insertTitledItems(db, ["a", "b", "c", "d", "e"]);
  const collections = {
    mixed: ["e", "b", "d", "a", "c"],
    only: ["a"],
    other: ["c", "e"],
  };
  for (const [id, members] of Object.entries(collections)) {
    await db
      .insertInto("media_collections")
      .values({ ...collectionFixture, id, name: id })
      .execute();
    await db
      .insertInto("media_collection_items")
      .values(
        members.map((mediaItemId, position) => ({
          media_collection_id: id,
          media_item_id: mediaItemId,
          position,
          created_at: FIXTURE_TIME,
        })),
      )
      .execute();
  }
  return db;
}

// Reads one collection's members in position order with their positions.
async function members(db: Kysely<DatabaseSchema>, id: string) {
  const rows = await db
    .selectFrom("media_collection_items")
    .select(["media_item_id", "position"])
    .where("media_collection_id", "=", id)
    .orderBy("position")
    .execute();
  return rows.map((row) => `${row.position}:${row.media_item_id}`);
}

describe("removeFromCatalog", () => {
  it("marks items removed and compacts each affected collection in its previous order", async () => {
    const db = await setup();

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["b", "a"] }, LATER),
    );

    await expect(members(db, "mixed")).resolves.toEqual(["0:e", "1:d", "2:c"]);
    await expect(members(db, "only")).resolves.toEqual([]);
    await expect(members(db, "other")).resolves.toEqual(["0:c", "1:e"]);
    await expect(
      db
        .selectFrom("media_items")
        .select(["id", "removed_at"])
        .orderBy("id")
        .execute(),
    ).resolves.toEqual([
      { id: "a", removed_at: LATER },
      { id: "b", removed_at: LATER },
      { id: "c", removed_at: null },
      { id: "d", removed_at: null },
      { id: "e", removed_at: null },
    ]);
    // Only collections that lost members record the change.
    await expect(
      db
        .selectFrom("media_collections")
        .select(["id", "updated_at"])
        .orderBy("id")
        .execute(),
    ).resolves.toEqual([
      { id: "mixed", updated_at: LATER },
      { id: "only", updated_at: LATER },
      { id: "other", updated_at: FIXTURE_TIME },
    ]);
  });

  it("gives a removed item its folder's type back, and keeps the rest", async () => {
    const db = await setup();
    const clipTypes = clipTypeWriter(db);
    await clipTypes.setFolderType(
      { mediaRootId: rootFixture.id, path: rootFixture.path },
      "commercial",
    );
    await clipTypes.setOwnTypes(["a", "c"], "promo");

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a", "b"] }, LATER),
    );

    await expect(
      db
        .selectFrom("media_items")
        .select(["id", "clip_type", "effective_clip_type"])
        .where("id", "in", ["a", "b", "c"])
        .orderBy("id")
        .execute(),
    ).resolves.toEqual([
      { id: "a", clip_type: null, effective_clip_type: "commercial" },
      { id: "b", clip_type: null, effective_clip_type: "commercial" },
      { id: "c", clip_type: "promo", effective_clip_type: "promo" },
    ]);
  });

  it("drops the removed items' source hints before any purge, keeping the rest", async () => {
    const db = await setup();
    await db
      .insertInto("media_item_source_hints")
      .values(
        ["a", "c"].map((id) => ({
          media_item_id: id,
          play_safe: 1,
          created_at: FIXTURE_TIME,
          updated_at: FIXTURE_TIME,
        })),
      )
      .execute();

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, LATER),
    );

    await expect(
      db
        .selectFrom("media_item_source_hints")
        .select("media_item_id")
        .execute(),
    ).resolves.toEqual([{ media_item_id: "c" }]);
  });

  it("takes the removed items out of buckets and exclusions and forgets which way a bumper goes, keeping the rest", async () => {
    const db = await setup();
    await db.insertInto("channels").values(channelFixture).execute();
    await replaceBucket(
      db,
      channelFixture.id,
      "bumper",
      ["a", "c"].map((mediaItemId) => ({
        source: { kind: "media_item", mediaItemId },
        hours: null,
      })),
    );
    await db
      .insertInto("media_collection_exclusions")
      .values(
        ["a", "c"].map((id) => ({
          media_collection_id: "mixed",
          media_item_id: id,
          created_at: FIXTURE_TIME,
        })),
      )
      .execute();
    await db
      .updateTable("media_items")
      .set({ bumper_direction: "in" })
      .where("id", "in", ["a", "c"])
      .execute();

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, LATER),
    );

    for (const table of [
      "channel_bucket_members",
      "media_collection_exclusions",
    ] as const) {
      await expect(
        db.selectFrom(table).select("media_item_id").execute(),
      ).resolves.toEqual([{ media_item_id: "c" }]);
    }
    await expect(
      db
        .selectFrom("media_items")
        .select("id")
        .where("bumper_direction", "is not", null)
        .execute(),
    ).resolves.toEqual([{ id: "c" }]);
  });

  it("drops everything about the removed items' breaks, keeping the rest", async () => {
    const db = await setup();
    const ids = ["a", "c"].map((id) => ({ media_item_id: id }));
    await db
      .insertInto("media_break_scans")
      .values(ids.map((id) => ({ ...id, state: "unchecked" as const })))
      .execute();
    await db
      .insertInto("media_break_candidates")
      .values(
        ids.map((id) => ({
          ...id,
          position: 0,
          instant_ms: 60_000,
          black_ms: 500,
          silence_ms: null,
        })),
      )
      .execute();
    await db
      .insertInto("media_break_requests")
      .values(
        ids.map((id) => ({
          ...id,
          goes_first: 1,
          runs_while_paused: 1,
          includes_chapter_marks: 1,
          requested_at: FIXTURE_TIME,
        })),
      )
      .execute();
    await db
      .insertInto("media_break_edits")
      .values(
        ids.map((id) => ({
          ...id,
          instant_ms: 60_000,
          action: "removed" as const,
        })),
      )
      .execute();

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, LATER),
    );

    for (const table of [
      "media_break_scans",
      "media_break_candidates",
      "media_break_requests",
      "media_break_edits",
    ] as const) {
      await expect(
        db.selectFrom(table).select("media_item_id").execute(),
      ).resolves.toEqual([{ media_item_id: "c" }]);
    }
  });

  it("drops the removed items' chapters and marks them not read, keeping the rest", async () => {
    const db = await setup();
    await db.updateTable("media_items").set({ chapters_version: 1 }).execute();
    await db
      .insertInto("media_chapters")
      .values(
        ["a", "c"].map((id) => ({
          media_item_id: id,
          position: 0,
          start_ms: 60_000,
        })),
      )
      .execute();

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, LATER),
    );

    await expect(
      db.selectFrom("media_chapters").select("media_item_id").execute(),
    ).resolves.toEqual([{ media_item_id: "c" }]);
    await expect(
      db
        .selectFrom("media_items")
        .select("id")
        .where("chapters_version", "is", null)
        .execute(),
    ).resolves.toEqual([{ id: "a" }]);
  });

  it("keeps one entry when a file it already remembers is deleted again", async () => {
    const db = await setup();
    const removeA = () =>
      runImmediateTransaction(db, (trx) =>
        removeFromCatalog(trx, { mediaItemIds: ["a"] }, LATER),
      );
    await removeA();
    // Returns the item with its entry still there, which a full scan clears.
    await db.updateTable("media_items").set({ removed_at: null }).execute();

    await removeA();

    await expect(
      db.selectFrom("deleted_media_files").selectAll().execute(),
    ).resolves.toEqual([
      { media_root_id: rootFixture.id, path_key: "/media/movies/a.mkv" },
    ]);
  });

  it("runs the same number of statements for 3,000 listed items as for 2", async () => {
    const db = await setup();
    const extra = Array.from({ length: 3_000 }, (_, index) => `extra-${index}`);
    await insertTitledItems(db, extra);
    const countRemoval = async (mediaItemIds: string[]) => {
      const counted = countQueries(db);
      await runImmediateTransaction(counted.db, (trx) =>
        removeFromCatalog(trx, { mediaItemIds }, LATER),
      );
      return counted.count();
    };

    const small = await countRemoval(["a", "b"]);
    const large = await countRemoval(extra);

    expect(large).toBe(small);
    await expect(
      db
        .selectFrom("deleted_media_files")
        .select((eb) => eb.fn.countAll().as("n"))
        .executeTakeFirst(),
    ).resolves.toEqual({ n: 3_002 });
  });
});
