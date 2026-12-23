import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { toSourceFacts } from "../../media-items/persistence/source-fact-columns.js";
import {
  itemFixture,
  itemFixtureAt,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { sourceFactsMigration } from "./038-source-facts.js";

afterEach(cleanUpTestEnvironment);

/** Opens a migrated database holding the fixture root and one item without facts. */
async function seeded() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  return db;
}

describe("038_source_facts", () => {
  it("drops the facts on down and leaves items unscanned on up", async () => {
    const db = await seeded();
    await db
      .updateTable("media_items")
      .set({
        video_codec: "h264",
        video_field_order: "interlaced",
        video_field_order_source: "detected",
        source_facts_version: 1,
      })
      .execute();
    const legacy = db as Kysely<unknown>;

    await sourceFactsMigration.down?.(legacy);

    const before = await db
      .selectFrom("media_items")
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(itemFixture).toMatchObject(before);
    expect(Object.keys(before)).not.toContainEqual(
      expect.stringMatching(/^(video|audio|subtitle|probed|source)_/),
    );

    await sourceFactsMigration.up(legacy);

    const after = await db
      .selectFrom("media_items")
      .selectAll()
      .executeTakeFirstOrThrow();
    expect(after).toEqual(itemFixture);
    expect(toSourceFacts(after)).toBeNull();
  });

  it.each([
    { video_field_order: "tt" },
    { video_field_order_source: "guessed" },
  ])("refuses the unknown value %o", async (override) => {
    const db = await seeded();

    await expect(
      db
        .insertInto("media_items")
        .values(
          itemFixtureAt(
            "item-invalid",
            "/media/movies/invalid.mkv",
            override as unknown as Partial<typeof itemFixture>,
          ),
        )
        .execute(),
    ).rejects.toThrow(/CHECK constraint/);
  });
});
