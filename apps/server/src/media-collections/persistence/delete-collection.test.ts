import { afterEach, describe, expect, it } from "vitest";

import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import { FIXTURE_TIME, rootFixture } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
} from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { deletionChange } from "./delete-collection.js";

afterEach(cleanUpTestEnvironment);

/** Opens a database holding a `doomed` collection of two items. */
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await insertCollectionOfItems(db, "doomed", [30_000, 30_000]);
  const remove = async () =>
    (
      await runImmediateTransaction(db, (trx) =>
        deletionChange("doomed")(trx, FIXTURE_TIME),
      )
    ).value;
  const members = () =>
    db.selectFrom("media_collection_items").select("media_item_id").execute();
  return { db, remove, members };
}

describe("deletionChange", () => {
  it("deletes a collection with its membership but not its media items", async () => {
    const { db, remove, members } = await setup();

    await expect(remove()).resolves.toEqual({ kind: "deleted" });
    await expect(remove()).resolves.toEqual({ kind: "not_found" });

    await expect(
      db.selectFrom("media_collections").selectAll().execute(),
    ).resolves.toEqual([]);
    await expect(members()).resolves.toEqual([]);
    await expect(
      db.selectFrom("media_items").selectAll().execute(),
    ).resolves.toHaveLength(2);
  });

  it("refuses a collection assignments play and names their channels", async () => {
    const { db, remove, members } = await setup();
    await db
      .insertInto("channels")
      .values([
        channelFixture,
        { ...channelFixture, id: "channel-second", number: "70" },
      ])
      .execute();
    await insertCollectionAssignment(db, { mediaCollectionId: "doomed" });
    await insertCollectionAssignment(db, {
      id: "assignment-second",
      channelId: "channel-second",
      mediaCollectionId: "doomed",
    });

    await expect(remove()).resolves.toEqual({
      kind: "in_use",
      channelIds: [channelFixture.id, "channel-second"],
      reservations: [],
    });
    await expect(members()).resolves.toHaveLength(2);
  });
});
