import type { Insertable, Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { MediaItemSourceHintsTable } from "../schema/media-item-source-hints-table.js";
import { FIXTURE_TIME, itemFixture } from "../../testing/catalog-fixtures.js";
import { seededMetadataDatabase } from "../../testing/metadata-match-fixtures.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";
import { sourceHintsMigration } from "./040-source-hints.js";

afterEach(cleanUpTestEnvironment);

const HINTS: Insertable<MediaItemSourceHintsTable> = {
  media_item_id: itemFixture.id,
  interlaced: 0,
  shape: "4:3",
  play_safe: 0,
  created_at: FIXTURE_TIME,
  updated_at: FIXTURE_TIME,
};

describe("040_source_hints", () => {
  it("drops the hints on down and leaves items without any on up", async () => {
    const db = await seededMetadataDatabase();
    await db.insertInto("media_item_source_hints").values(HINTS).execute();
    const legacy = db as Kysely<unknown>;

    await sourceHintsMigration.down?.(legacy);
    await sourceHintsMigration.up(legacy);

    await expect(
      db.selectFrom("media_item_source_hints").selectAll().execute(),
    ).resolves.toEqual([]);
    await expect(
      db.selectFrom("media_items").selectAll().execute(),
    ).resolves.toEqual([itemFixture]);
  });

  it("deletes the hints with their item", async () => {
    const db = await seededMetadataDatabase();
    await db.insertInto("media_item_source_hints").values(HINTS).execute();

    await db.deleteFrom("media_items").execute();

    await expect(
      db.selectFrom("media_item_source_hints").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it.each([
    { interlaced: 2 },
    { shape: "16:10" },
    { play_safe: 2 },
    { interlaced: null, shape: null, play_safe: 0 },
    { created_at: 1.5 },
    { updated_at: -1 },
  ])("refuses %o", async (override) => {
    const db = await seededMetadataDatabase();

    await expect(
      db
        .insertInto("media_item_source_hints")
        // Typed as the valid row, since the override deliberately breaks it.
        .values({ ...HINTS, ...(override as object) })
        .execute(),
    ).rejects.toThrow(/CHECK constraint/);
  });

  it("refuses hints for an unknown item", async () => {
    const db = await seededMetadataDatabase();

    await expect(
      db
        .insertInto("media_item_source_hints")
        .values({ ...HINTS, media_item_id: "missing" })
        .execute(),
    ).rejects.toThrow(/FOREIGN KEY constraint/);
  });
});
