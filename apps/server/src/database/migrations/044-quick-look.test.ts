import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  animeRootFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { quickLookMigration } from "./044-quick-look.js";

afterEach(cleanUpTestEnvironment);

describe("044_quick_look", () => {
  it("turns the daily look on for an existing server and keeps its other settings", async () => {
    const { db } = await openTestDatabase();
    const legacy = db as Kysely<unknown>;
    await quickLookMigration.down?.(legacy);
    await db
      .updateTable("server_settings")
      .set({ programming_timezone: "Europe/Oslo" })
      .execute();

    await quickLookMigration.up(legacy);

    await expect(
      db
        .selectFrom("server_settings")
        .select(["programming_timezone", "daily_look"])
        .execute(),
    ).resolves.toEqual([
      { programming_timezone: "Europe/Oslo", daily_look: 1 },
    ]);
  });

  it.each([2, null])("refuses the daily look value %s", async (value) => {
    const { db } = await openTestDatabase();

    await expect(
      db
        .updateTable("server_settings")
        // Typed as a number, since null deliberately breaks the column.
        .set({ daily_look: value as number })
        .execute(),
    ).rejects.toThrow(/constraint/);
  });

  it("keeps one entry per root and path, and drops a root's entries with it", async () => {
    const { db } = await openTestDatabase();
    await db
      .insertInto("media_roots")
      .values([rootFixture, animeRootFixture])
      .execute();
    const insert = (rootId: string) =>
      db
        .insertInto("deleted_media_files")
        .values({ media_root_id: rootId, path_key: "/a.mkv" })
        .execute();
    await insert(rootFixture.id);
    await insert(animeRootFixture.id);

    await expect(insert(rootFixture.id)).rejects.toThrow(/unique constraint/i);
    await expect(insert("unknown")).rejects.toThrow(/foreign key constraint/i);

    await db
      .deleteFrom("media_roots")
      .where("id", "=", rootFixture.id)
      .execute();
    await expect(
      db.selectFrom("deleted_media_files").selectAll().execute(),
    ).resolves.toEqual([
      { media_root_id: animeRootFixture.id, path_key: "/a.mkv" },
    ]);
  });
});
