import { afterEach, describe, expect, it } from "vitest";

import { BucketRepository } from "../../channel-buckets/bucket-repository.js";
import {
  collectionFixture,
  FIXTURE_TIME,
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
import {
  findChannelsPlayingCollections,
  findChannelsUsingCollections,
} from "./channels-using-collection.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
} from "../../testing/schedule-fixtures.js";

afterEach(cleanUpTestEnvironment);

describe("findChannelsPlayingCollections", () => {
  it("lists every channel with an assignment of the collection, in ID order", async () => {
    const { db } = await openTestDatabase();
    await db
      .insertInto("channels")
      .values([
        channelFixture,
        { ...channelFixture, id: "channel-second", number: "70" },
        { ...channelFixture, id: "channel-third", number: "71" },
      ])
      .execute();
    await db.insertInto("media_roots").values(rootFixture).execute();
    await db
      .insertInto("media_collections")
      .values(collectionFixture)
      .execute();
    // Inserted second-channel first, so ID order cannot come from insert order.
    await insertCollectionAssignment(db, {
      id: "assignment-second",
      channelId: "channel-second",
    });
    await insertCollectionAssignment(db);
    // A generated block is history, not configuration, so it never counts.
    await db
      .insertInto("programming_blocks")
      .values({ ...programmingBlockFixture, channel_id: "channel-third" })
      .execute();

    await expect(
      findChannelsPlayingCollections(db, [collectionFixture.id], 0),
    ).resolves.toEqual([channelFixture.id, "channel-second"]);
    await expect(
      findChannelsPlayingCollections(db, ["unused-collection"], 0),
    ).resolves.toEqual([]);
  });

  it("counts a reservation of the collection only until it ends", async () => {
    const { db } = await openTestDatabase();
    await db.insertInto("channels").values(channelFixture).execute();
    await db.insertInto("media_roots").values(rootFixture).execute();
    await db
      .insertInto("media_collections")
      .values(collectionFixture)
      .execute();
    await db
      .insertInto("reservations")
      .values({
        id: "reservation-1",
        channel_id: channelFixture.id,
        starts_at: 1_000,
        ends_at: 2_000,
        end_kind: "explicit",
        source_kind: "collection",
        media_collection_id: collectionFixture.id,
        playback_mode: "chronological",
        created_at: 0,
        updated_at: 0,
      })
      .execute();

    await expect(
      findChannelsPlayingCollections(db, [collectionFixture.id], 1_999),
    ).resolves.toEqual([channelFixture.id]);
    await expect(
      findChannelsPlayingCollections(db, [collectionFixture.id], 2_000),
    ).resolves.toEqual([]);
  });
});

describe("findChannelsUsingCollections", () => {
  it("adds each channel with one in a bucket, which never counts as playing it", async () => {
    const { db } = await openTestDatabase();
    await db
      .insertInto("channels")
      .values(
        ["a", "b", "c", "d"].map((id, index) => ({
          ...channelFixture,
          id,
          number: String(70 + index),
        })),
      )
      .execute();
    await db.insertInto("media_roots").values(rootFixture).execute();
    for (const id of ["ads", "shows", "other"]) {
      await insertCollectionOfItems(db, id, [30_000]);
    }
    const buckets = new BucketRepository(db);
    const hold = (channelId: string, ...ids: string[]) =>
      buckets.replace(
        db,
        channelId,
        "commercial",
        ids.map((mediaCollectionId) => ({
          source: { kind: "collection", mediaCollectionId },
          hours: null,
        })),
        FIXTURE_TIME,
      );
    await hold("c", "ads", "shows");
    await hold("a", "ads");
    await hold("d", "other");
    await insertCollectionAssignment(db, {
      channelId: "b",
      mediaCollectionId: "shows",
    });

    const asked = ["ads", "shows"];
    await expect(findChannelsUsingCollections(db, asked, 0)).resolves.toEqual([
      "a",
      "b",
      "c",
    ]);
    await expect(findChannelsPlayingCollections(db, asked, 0)).resolves.toEqual(
      ["b"],
    );
    await expect(findChannelsUsingCollections(db, [], 0)).resolves.toEqual([]);
  });
});
