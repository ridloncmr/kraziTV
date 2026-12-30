import type { Kysely } from "kysely";
import { afterEach, expect, it } from "vitest";

import { itemFixture, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { measuredLoudnessMigration } from "./055-measured-loudness.js";

afterEach(cleanUpTestEnvironment);

it("leaves every existing file unmeasured", async () => {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db
    .insertInto("media_items")
    .values({ ...itemFixture, loudness_lufs: -20.5, loudness_measured_at: 1 })
    .execute();
  const legacy = db as Kysely<unknown>;
  await measuredLoudnessMigration.down?.(legacy);

  await measuredLoudnessMigration.up(legacy);

  await expect(
    db.selectFrom("media_items").selectAll().executeTakeFirst(),
  ).resolves.toEqual(itemFixture);
});
