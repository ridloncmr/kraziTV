import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { itemFixture, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { breakEditsMigration } from "./047-break-edits.js";

afterEach(cleanUpTestEnvironment);

/** Opens a migrated database holding one item the owner added a break to. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  await db
    .insertInto("media_break_scans")
    .values({
      media_item_id: itemFixture.id,
      state: "unchecked",
      no_breaks: 1,
      edited_file_size: 700,
      edited_file_modified_at: 1_600,
    })
    .execute();
  await db
    .insertInto("media_break_edits")
    .values({
      media_item_id: itemFixture.id,
      instant_ms: 600_000,
      action: "added",
    })
    .execute();
  return db;
}

describe("047_break_edits", () => {
  it("drops only the edits on down and leaves items unedited on up", async () => {
    const db = await seeded();
    const legacy = db as Kysely<unknown>;

    await breakEditsMigration.down?.(legacy);
    await breakEditsMigration.up(legacy);

    await expect(
      db.selectFrom("media_break_edits").selectAll().execute(),
    ).resolves.toEqual([]);
    await expect(
      db.selectFrom("media_break_scans").selectAll().execute(),
    ).resolves.toMatchObject([
      {
        media_item_id: itemFixture.id,
        no_breaks: 1,
        edited_file_size: null,
        edited_file_modified_at: null,
      },
    ]);
  });

  it.each([{ instant_ms: -1 }, { instant_ms: 1.5 }, { action: "moved" }])(
    "refuses the edit change %o",
    async (change) => {
      const db = await seeded();

      await expect(
        db
          .updateTable("media_break_edits")
          .set(change as { instant_ms: number })
          .execute(),
      ).rejects.toThrow(/CHECK constraint/);
    },
  );

  it("deletes an item's edits when a purge deletes the item", async () => {
    const db = await seeded();

    await db.deleteFrom("media_items").execute();

    await expect(
      db.selectFrom("media_break_edits").selectAll().execute(),
    ).resolves.toEqual([]);
  });
});
