import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  collectionFixture,
  itemFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  channelFixture,
  programmingBlockFixture,
} from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { purgedAiringsMigration } from "./051-purged-airings.js";

afterEach(cleanUpTestEnvironment);

// Seeds a block and what it references.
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

describe("051_purged_airings", () => {
  it("reads an existing block back as having lost nothing", async () => {
    const db = await seeded();
    const legacy = db as Kysely<unknown>;
    await purgedAiringsMigration.down?.(legacy);

    await purgedAiringsMigration.up(legacy);

    await expect(
      db
        .selectFrom("programming_blocks")
        .select(["purged_programs", "purged_ms"])
        .execute(),
    ).resolves.toEqual([{ purged_programs: 0, purged_ms: 0 }]);
  });

  it.each([
    { purged_programs: -1 },
    { purged_programs: 0.5 },
    { purged_ms: -1 },
    { purged_ms: 0.5 },
  ])("refuses %o", async (values) => {
    const db = await seeded();

    await expect(
      db.updateTable("programming_blocks").set(values).execute(),
    ).rejects.toThrow(/CHECK constraint/);
  });
});
