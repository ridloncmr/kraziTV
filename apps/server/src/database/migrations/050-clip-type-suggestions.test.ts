import { afterEach, describe, expect, it } from "vitest";

import { itemFixture, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const declined = { media_item_id: itemFixture.id, declined_at: 1 };

/** Opens a database whose one file had its suggestion declined. */
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  await db
    .insertInto("clip_type_suggestion_decisions")
    .values(declined)
    .execute();
  return { db };
}

describe("050_clip_type_suggestions", () => {
  it("forgets a decline with its file", async () => {
    const { db } = await setup();

    await db.deleteFrom("media_items").execute();

    await expect(
      db.selectFrom("clip_type_suggestion_decisions").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it("holds one decline per cataloged file, at a whole instant", async () => {
    const { db } = await setup();

    for (const [row, message] of [
      [declined, /UNIQUE/],
      [{ ...declined, media_item_id: "nope" }, /FOREIGN KEY/],
      [{ ...declined, media_item_id: "nope", declined_at: 1.5 }, /CHECK/],
    ] as const) {
      await expect(
        db.insertInto("clip_type_suggestion_decisions").values(row).execute(),
      ).rejects.toThrow(message);
    }
  });
});
