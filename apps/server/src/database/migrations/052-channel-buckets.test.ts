import type { Insertable } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import {
  collectionFixture,
  FIXTURE_TIME,
  itemFixture,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { ChannelBucketMemberTable } from "../schema/channel-bucket-member-table.js";

afterEach(cleanUpTestEnvironment);

type Row = Insertable<ChannelBucketMemberTable>;

const collectionRow: Row = {
  channel_id: channelFixture.id,
  bucket: "commercial",
  position: 0,
  source_kind: "collection",
  media_collection_id: collectionFixture.id,
  media_item_id: null,
  start_minute: null,
  end_minute: null,
  created_at: FIXTURE_TIME,
};
const itemRow: Row = {
  ...collectionRow,
  position: 1,
  source_kind: "media_item",
  media_collection_id: null,
  media_item_id: itemFixture.id,
};
const generatedRow: Row = {
  ...collectionRow,
  position: 2,
  source_kind: "generated",
  media_collection_id: null,
};

/** Opens a database whose channel has one of each kind of source in a bucket. */
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_items").values(itemFixture).execute();
  await db.insertInto("media_collections").values(collectionFixture).execute();
  await db
    .insertInto("channel_bucket_members")
    .values([collectionRow, itemRow, generatedRow])
    .execute();
  const add = (row: Row) =>
    db.insertInto("channel_bucket_members").values(row).execute();
  const kinds = async () =>
    (
      await db
        .selectFrom("channel_bucket_members")
        .select("source_kind")
        .orderBy("position")
        .execute()
    ).map((row) => row.source_kind);
  return { db, add, kinds };
}

describe("052_channel_buckets", () => {
  it("drops a member with its collection, its item, and its channel", async () => {
    const { db, kinds } = await setup();

    await db.deleteFrom("media_collections").execute();
    await expect(kinds()).resolves.toEqual(["media_item", "generated"]);
    await db.deleteFrom("media_items").execute();
    await expect(kinds()).resolves.toEqual(["generated"]);
    await db.deleteFrom("channels").execute();
    await expect(kinds()).resolves.toEqual([]);
  });

  it("holds a source once in a bucket, and again in another", async () => {
    const { add } = await setup();

    for (const row of [collectionRow, itemRow, generatedRow]) {
      await expect(add({ ...row, position: 9 })).rejects.toThrow(/UNIQUE/);
      await expect(add({ ...row, bucket: "filler" })).resolves.toBeDefined();
    }
  });

  it("holds exactly the source its kind names", async () => {
    const { add } = await setup();
    const other = { bucket: "filler", position: 0 } as const;

    for (const row of [
      { ...collectionRow, media_item_id: itemFixture.id },
      { ...collectionRow, media_collection_id: null },
      { ...itemRow, media_collection_id: collectionFixture.id },
      { ...itemRow, media_item_id: null },
      { ...generatedRow, media_item_id: itemFixture.id },
      { ...generatedRow, media_collection_id: collectionFixture.id },
    ]) {
      await expect(add({ ...row, ...other })).rejects.toThrow(/CHECK.*_source/);
    }
  });

  it("holds both hours or neither, within one day and never equal", async () => {
    const { add } = await setup();
    const withHours = (start: number | null, end: number | null) =>
      add({
        ...collectionRow,
        bucket: "filler",
        start_minute: start,
        end_minute: end,
      });

    for (const [start, end] of [
      [60, null],
      [null, 60],
      [60, 60],
      [-1, 60],
      [60, 1440],
      [0.5, 60],
    ] as const) {
      await expect(withHours(start, end)).rejects.toThrow(/CHECK.*_hours/);
    }
    await expect(withHours(1439, 0)).resolves.toBeDefined();
  });

  it("knows no bucket for shows", async () => {
    const { add } = await setup();

    await expect(
      add({ ...collectionRow, bucket: "show" as Row["bucket"] }),
    ).rejects.toThrow(/CHECK.*_bucket_known/);
  });
});
