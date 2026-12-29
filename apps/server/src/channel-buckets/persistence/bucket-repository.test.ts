import { afterEach, describe, expect, it } from "vitest";

import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { BucketRepository } from "./bucket-repository.js";
import type { Bucket, BucketMember } from "../contracts.js";

afterEach(cleanUpTestEnvironment);

const CHANNEL_ID = channelFixture.id;
const ADS: BucketMember = {
  source: { kind: "collection", mediaCollectionId: collectionFixture.id },
  hours: null,
};
const LATE_NIGHT = { startMinute: 22 * 60, endMinute: 4 * 60 };

function single(mediaItemId: string): BucketMember {
  return { source: { kind: "media_item", mediaItemId }, hours: null };
}

// One channel, one collection, and the named files, with a writer that stands
// in for the schedule input change around every write.
async function setup(itemIds = ["spot", "jingle"]) {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db.insertInto("media_collections").values(collectionFixture).execute();
  await insertTitledItems(db, itemIds);
  const buckets = new BucketRepository(db);
  const replace = (
    bucket: Bucket,
    members: BucketMember[],
    now = FIXTURE_TIME,
  ) => buckets.replace(db, CHANNEL_ID, bucket, members, now);
  // What is stored of each member, without what it can air.
  const read = async (bucket: Bucket) =>
    (await buckets.readForChannel(CHANNEL_ID))
      ?.find((contents) => contents.bucket === bucket)
      ?.members.map(({ source, hours }) => ({ source, hours }));
  return { db, buckets, replace, read };
}

describe("BucketRepository", () => {
  it("lists six empty buckets in the owner's order for a channel with none filled", async () => {
    const { buckets } = await setup();

    await expect(buckets.readForChannel(CHANNEL_ID)).resolves.toEqual(
      [
        "commercial",
        "filler",
        "promo",
        "bumper",
        "station_id",
        "infomercial",
      ].map((bucket) => ({ bucket, members: [], clips: [] })),
    );
  });

  it("keeps members in saved order with their hours, and replaces only the named bucket", async () => {
    const { replace, read } = await setup();
    const members = [single("spot"), { ...ADS, hours: LATE_NIGHT }];
    await replace("commercial", members);
    await replace("filler", [ADS]);

    await expect(read("commercial")).resolves.toEqual(members);

    const reordered = [ADS, single("jingle"), single("spot")];
    await expect(replace("commercial", reordered)).resolves.toEqual({
      kind: "replaced",
      contents: { bucket: "commercial", members: reordered },
    });
    await expect(read("commercial")).resolves.toEqual(reordered);
    await expect(read("filler")).resolves.toEqual([ADS]);

    await replace("commercial", []);
    await expect(read("commercial")).resolves.toEqual([]);
  });

  it("refuses a source twice in one bucket but allows it in two", async () => {
    const { replace, read } = await setup();

    await expect(
      replace("bumper", [ADS, { ...ADS, hours: LATE_NIGHT }]),
    ).rejects.toThrow(/UNIQUE/);
    await replace("bumper", [ADS]);
    await replace("station_id", [ADS]);

    await expect(read("bumper")).resolves.toEqual([ADS]);
    await expect(read("station_id")).resolves.toEqual([ADS]);
  });

  it("writes nothing when the bucket already holds exactly that", async () => {
    const { db, replace } = await setup();
    const saved = { ...ADS, hours: LATE_NIGHT };
    await replace("promo", [saved, single("spot")]);
    // The same members with their fields named in another order.
    const same = {
      hours: { endMinute: 4 * 60, startMinute: 22 * 60 },
      source: ADS.source,
    };

    await expect(
      replace("promo", [same, single("spot")], FIXTURE_TIME + 1),
    ).resolves.toMatchObject({ kind: "unchanged" });

    const rows = await db
      .selectFrom("channel_bucket_members")
      .select("created_at")
      .execute();
    expect(rows.map((row) => row.created_at)).toEqual([
      FIXTURE_TIME,
      FIXTURE_TIME,
    ]);
  });

  it("sees a change of hours or of order alone", async () => {
    const { replace } = await setup();
    await replace("promo", [ADS, single("spot")]);

    await expect(
      replace("promo", [{ ...ADS, hours: LATE_NIGHT }, single("spot")]),
    ).resolves.toMatchObject({ kind: "replaced" });
    await expect(
      replace("promo", [single("spot"), { ...ADS, hours: LATE_NIGHT }]),
    ).resolves.toMatchObject({ kind: "replaced" });
  });

  it("keeps the saved order of more members than one statement inserts", async () => {
    const ids = Array.from({ length: 1_201 }, (_, index) => `spot-${index}`);
    const { replace, read } = await setup(ids);
    const members = ids.map(single);

    await replace("commercial", members);

    await expect(read("commercial")).resolves.toEqual(members);
  });
});
