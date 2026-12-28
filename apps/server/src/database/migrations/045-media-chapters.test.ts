import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { itemFixture, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { mediaChaptersMigration } from "./045-media-chapters.js";

afterEach(cleanUpTestEnvironment);

/** Opens a migrated database holding one item with one chapter. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db
    .insertInto("media_items")
    .values({ ...itemFixture, chapters_version: 1 })
    .execute();
  await db
    .insertInto("media_chapters")
    .values({ media_item_id: itemFixture.id, position: 0, start_ms: 0 })
    .execute();
  return db;
}

describe("045_media_chapters", () => {
  it("drops only the chapters on down and leaves items not read on up", async () => {
    const db = await seeded();
    const legacy = db as Kysely<unknown>;

    await mediaChaptersMigration.down?.(legacy);
    const { chapters_version: _, ...withoutVersion } = itemFixture;
    await expect(
      db.selectFrom("media_items").selectAll().execute(),
    ).resolves.toEqual([withoutVersion]);

    await mediaChaptersMigration.up(legacy);
    await expect(
      db.selectFrom("media_items").selectAll().execute(),
    ).resolves.toEqual([itemFixture]);
    await expect(
      db.selectFrom("media_chapters").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it.each([-1, 1.5])("refuses the start %s", async (start_ms) => {
    const db = await seeded();

    await expect(
      db.updateTable("media_chapters").set({ start_ms }).execute(),
    ).rejects.toThrow(/CHECK constraint/);
  });

  it("deletes an item's chapters when a purge deletes the item", async () => {
    const db = await seeded();

    await db.deleteFrom("media_items").execute();

    await expect(
      db.selectFrom("media_chapters").selectAll().execute(),
    ).resolves.toEqual([]);
  });
});
