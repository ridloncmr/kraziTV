import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../schema/database-schema.js";
import { itemFixture, rootFixture } from "../../testing/catalog-fixtures.js";
import { stopMigrationBefore } from "../../testing/stopped-migration.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { clipTypesMigration } from "./049-clip-types.js";

afterEach(cleanUpTestEnvironment);

const folderType = {
  media_root_id: rootFixture.id,
  path: "/media/movies/Ads",
  path_key: "/media/movies/Ads",
  clip_type: "commercial",
} as const;

/** Opens a database holding one root and one file in it. */
async function setup() {
  const { db, databasePath } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  return { db, databasePath };
}

function readTypes(db: Kysely<DatabaseSchema>) {
  return db
    .selectFrom("media_items")
    .select(["clip_type", "effective_clip_type"])
    .execute();
}

describe("049_clip_types", () => {
  it("makes every existing item a show with no type of its own", async () => {
    const { db } = await setup();
    const legacy = db as Kysely<unknown>;
    await db
      .updateTable("media_items")
      .set({ clip_type: "promo", effective_clip_type: "promo" })
      .execute();
    await clipTypesMigration.down?.(legacy);

    await clipTypesMigration.up(legacy);

    await expect(readTypes(db)).resolves.toEqual([
      { clip_type: null, effective_clip_type: "show" },
    ]);
  });

  it.each([
    ["first", /add column clip_type/],
    ["second", /add column effective_clip_type/],
    ["last", /^commit$/],
  ])(
    "can run again after a start stopped it behind its %s statement",
    async (_label, stopBefore) => {
      const { db, databasePath } = await setup();
      const legacy = db as Kysely<unknown>;
      await clipTypesMigration.down?.(legacy);
      await stopMigrationBefore(databasePath, clipTypesMigration, stopBefore);

      await clipTypesMigration.up(legacy);

      await expect(readTypes(db)).resolves.toEqual([
        { clip_type: null, effective_clip_type: "show" },
      ]);
    },
  );

  it("deletes a root's folder types with the root", async () => {
    const { db } = await setup();
    await db.insertInto("media_folder_types").values(folderType).execute();
    await db.deleteFrom("media_items").execute();

    await db.deleteFrom("media_roots").execute();

    await expect(
      db.selectFrom("media_folder_types").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it("refuses an unknown type anywhere, and a null effective one", async () => {
    const { db } = await setup();
    // Typed as known, since each deliberately breaks its column.
    const unknown = "advert" as "commercial";

    await expect(
      db
        .insertInto("media_folder_types")
        .values({ ...folderType, clip_type: unknown })
        .execute(),
    ).rejects.toThrow(/constraint/);
    for (const values of [
      { clip_type: unknown },
      { effective_clip_type: unknown },
      { effective_clip_type: null as unknown as "show" },
    ]) {
      await expect(
        db.updateTable("media_items").set(values).execute(),
      ).rejects.toThrow(/constraint/);
    }
    await expect(readTypes(db)).resolves.toEqual([
      { clip_type: null, effective_clip_type: "show" },
    ]);
  });
});
