import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import { loadConfigurationRevision } from "../../schedules/persistence/assignment-sources.js";
import {
  collectionMember,
  itemMember,
  replaceBucket,
} from "../../testing/bucket-fixtures.js";
import { FIXTURE_TIME, rootFixture } from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { insertCollectionOfItems } from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { Bucket } from "../contracts.js";
import { removeFromBuckets } from "./remove-from-buckets.js";

afterEach(cleanUpTestEnvironment);

const CHANNELS = ["one", "two", "three"];

/**
 * Opens a database of three channels, a collection `ads`, and its items
 * `ads-1` to `ads-5`. A bucket's members are named by those IDs.
 */
async function setup() {
  const { db } = await openTestDatabase();
  await db
    .insertInto("channels")
    .values(
      CHANNELS.map((id, index) => ({
        ...channelFixture,
        id,
        number: String(70 + index),
      })),
    )
    .execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await insertCollectionOfItems(db, "ads", [1, 2, 3, 4, 5]);
  const fill = (channelId: string, bucket: Bucket, ids: string[]) =>
    replaceBucket(
      db,
      channelId,
      bucket,
      ids.map((id) => (id === "ads" ? collectionMember(id) : itemMember(id))),
    );
  return { db, fill };
}

/** Reads one bucket's members as `position:source`, in position order. */
async function read(
  db: Kysely<DatabaseSchema>,
  channelId: string,
  bucket: Bucket,
) {
  const rows = await db
    .selectFrom("channel_bucket_members")
    .selectAll()
    .where("channel_id", "=", channelId)
    .where("bucket", "=", bucket)
    .orderBy("position")
    .execute();
  return rows.map(
    (row) =>
      `${row.position}:${row.media_collection_id ?? row.media_item_id ?? row.source_kind}`,
  );
}

function removeItems(db: Kysely<DatabaseSchema>, ids: string[]) {
  return runImmediateTransaction(db, (trx) =>
    removeFromBuckets(trx, { mediaItemIds: jsonIdList(ids) }, FIXTURE_TIME),
  );
}

describe("removeFromBuckets", () => {
  it("takes files out of every bucket naming them and closes the gaps in order", async () => {
    const { db, fill } = await setup();
    await fill("two", "commercial", [
      "ads-4",
      "ads-1",
      "ads-5",
      "ads",
      "ads-2",
    ]);
    await db
      .insertInto("channel_bucket_members")
      .values({
        channel_id: "two",
        bucket: "commercial",
        position: 5,
        source_kind: "generated",
        created_at: FIXTURE_TIME,
      })
      .execute();
    await fill("two", "filler", ["ads-1", "ads-3"]);
    await fill("one", "promo", ["ads-5", "ads-3"]);
    await fill("one", "bumper", ["ads-1"]);
    await fill("three", "bumper", ["ads-3", "ads"]);

    await expect(removeItems(db, ["ads-1", "ads-5"])).resolves.toEqual([
      "one",
      "two",
    ]);

    await expect(read(db, "two", "commercial")).resolves.toEqual([
      "0:ads-4",
      "1:ads",
      "2:ads-2",
      "3:generated",
    ]);
    await expect(read(db, "two", "filler")).resolves.toEqual(["0:ads-3"]);
    await expect(read(db, "one", "promo")).resolves.toEqual(["0:ads-3"]);
    await expect(read(db, "one", "bumper")).resolves.toEqual([]);
    await expect(read(db, "three", "bumper")).resolves.toEqual([
      "0:ads-3",
      "1:ads",
    ]);
    // Once for a channel, however many of its buckets lost something.
    await expect(
      Promise.all(CHANNELS.map((id) => loadConfigurationRevision(db, id))),
    ).resolves.toEqual([1, 1, 0]);
  });

  it("takes a collection out and leaves its files that a bucket names itself", async () => {
    const { db, fill } = await setup();
    await fill("one", "commercial", ["ads", "ads-1", "ads-2"]);
    await fill("two", "commercial", ["ads-1"]);

    await expect(
      runImmediateTransaction(db, (trx) =>
        removeFromBuckets(trx, { mediaCollectionId: "ads" }, FIXTURE_TIME),
      ),
    ).resolves.toEqual(["one"]);

    await expect(read(db, "one", "commercial")).resolves.toEqual([
      "0:ads-1",
      "1:ads-2",
    ]);
    await expect(read(db, "two", "commercial")).resolves.toEqual(["0:ads-1"]);
  });

  // Reading thousands of removed IDs again for each of 150 buckets took 1.5 s.
  it("looks the removed files up once, not again for each bucket", async () => {
    const { db, fill } = await setup();
    for (const id of CHANNELS) await fill(id, "filler", ["ads-1", "ads-2"]);
    let namingThem = 0;
    let deletes = 0;
    const counted = countQueries(db, (node) => {
      if (node.kind === "DeleteQueryNode") deletes += 1;
      if (JSON.stringify(node).includes("ads-1")) namingThem += 1;
    });

    await removeItems(counted.db, ["ads-1"]);

    expect(deletes).toBe(CHANNELS.length);
    expect(namingThem).toBe(1);
  });

  it("works through each bucket on a turn of its own", async () => {
    const { db, fill } = await setup();
    for (const id of CHANNELS) await fill(id, "filler", ["ads-1", "ads-2"]);
    let turn = 0;
    let isDone = false;
    const deletes: number[] = [];
    const counted = countQueries(db, (node) => {
      if (node.kind === "DeleteQueryNode") deletes.push(turn);
    });
    const count = () => {
      turn += 1;
      if (!isDone) setImmediate(count);
    };
    setImmediate(count);

    await removeItems(counted.db, ["ads-1"]);
    isDone = true;

    expect(new Set(deletes).size).toBe(CHANNELS.length);
    expect(deletes).toHaveLength(CHANNELS.length);
  });
});
