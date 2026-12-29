import type { Insertable } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { MediaItemTable } from "../../database/schema/media-item-table.js";
import { insertMembers } from "../../media-collections/persistence/collection-rows.js";
import { loadCollectionMembers } from "../../schedules/persistence/assignment-sources.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { insertCollectionOfItems } from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { BucketRepository } from "./bucket-repository.js";
import type { Bucket, BucketMember } from "../contracts.js";
import { resolveBuckets } from "./resolve-buckets.js";

afterEach(cleanUpTestEnvironment);

const CHANNEL_ID = channelFixture.id;
const LATE_NIGHT = { startMinute: 22 * 60, endMinute: 4 * 60 };
const MORNING = { startMinute: 6 * 60, endMinute: 9 * 60 };

type Hours = BucketMember["hours"];

function collection(
  mediaCollectionId: string,
  hours: Hours = null,
): BucketMember {
  return { source: { kind: "collection", mediaCollectionId }, hours };
}

function single(mediaItemId: string, hours: Hours = null): BucketMember {
  return { source: { kind: "media_item", mediaItemId }, hours };
}

// One channel whose buckets are written as the routes write them, over files
// the test names: `add("ads", [30_000])` makes the collection `ads` of `ads-1`.
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  const buckets = new BucketRepository(db);
  const change = (id: string, values: Partial<Insertable<MediaItemTable>>) =>
    db.updateTable("media_items").set(values).where("id", "=", id).execute();
  const fill = (bucket: Bucket, members: BucketMember[]) =>
    buckets.replace(db, CHANNEL_ID, bucket, members, FIXTURE_TIME);
  return {
    db,
    change,
    fill,
    add: (id: string, durationsMs: readonly number[]) =>
      insertCollectionOfItems(db, id, durationsMs),
    // Collects files that are already in the catalog.
    group: async (id: string, itemIds: readonly string[]) => {
      await db
        .insertInto("media_collections")
        .values({ ...collectionFixture, id, name: id })
        .execute();
      await insertMembers(db, id, itemIds, FIXTURE_TIME);
    },
    // Fills Commercials alone, then resolves it.
    resolve: async (members: BucketMember[]) => {
      await fill("commercial", members);
      const resolved = await resolveBuckets(db, CHANNEL_ID);
      return resolved[0];
    },
  };
}

describe("resolveBuckets", () => {
  it("counts a clip two members hold once, with the hours of both", async () => {
    const { add, group, resolve } = await setup();
    await add("ads", [30_000, 15_000]);
    await group("late", ["ads-2"]);

    await expect(
      resolve([collection("late", LATE_NIGHT), collection("ads", MORNING)]),
    ).resolves.toEqual({
      bucket: "commercial",
      members: [
        {
          ...collection("late", LATE_NIGHT),
          name: "late",
          itemCount: 1,
          clipCount: 1,
          tooShortCount: 0,
        },
        {
          ...collection("ads", MORNING),
          name: "ads",
          itemCount: 2,
          clipCount: 2,
          tooShortCount: 0,
        },
      ],
      clips: [
        {
          mediaItemId: "ads-2",
          durationMs: 15_000,
          direction: null,
          hours: [LATE_NIGHT, MORNING],
        },
        {
          mediaItemId: "ads-1",
          durationMs: 30_000,
          direction: null,
          hours: [MORNING],
        },
      ],
    });
  });

  it("lets a clip air any time once one member holding it has no hours, in either order", async () => {
    const { add, resolve } = await setup();
    await add("ads", [30_000]);
    const always = [{ mediaItemId: "ads-1", durationMs: 30_000, hours: null }];

    for (const members of [
      [collection("ads", LATE_NIGHT), single("ads-1")],
      [single("ads-1"), collection("ads", LATE_NIGHT)],
    ]) {
      await expect(resolve(members)).resolves.toMatchObject({ clips: always });
    }
  });

  it("keeps a clip as long as the prepare lead and leaves out any shorter one", async () => {
    const { add, resolve } = await setup();
    await add("bumpers", [3_000, 2_999, 2_000]);

    await expect(resolve([collection("bumpers")])).resolves.toMatchObject({
      members: [{ itemCount: 3, clipCount: 1, tooShortCount: 2 }],
      clips: [{ mediaItemId: "bumpers-1" }],
    });
  });

  it.each([
    ["missing", { status: "missing" }],
    [
      "impossible to probe",
      { status: "probe_failed", probe_error: "unreadable" },
    ],
    ["removed", { removed_at: FIXTURE_TIME }],
  ] as const)(
    "leaves out a file that is %s, which its collection still holds",
    async (_, values) => {
      const { add, change, resolve } = await setup();
      await add("ads", [30_000, 30_000, 30_000]);
      await change("ads-2", values);

      const resolved = await resolve([collection("ads"), single("ads-3")]);
      expect(resolved.clips.map((clip) => clip.mediaItemId)).toEqual([
        "ads-1",
        "ads-3",
      ]);
      expect(resolved.members).toMatchObject([
        { itemCount: 3, clipCount: 2, tooShortCount: 0 },
        { name: "ads-3", itemCount: 1, clipCount: 1, tooShortCount: 0 },
      ]);
    },
  );

  it("counts only a playable file as too short, not a missing one", async () => {
    const { add, change, resolve } = await setup();
    await add("ads", [2_000, 2_000]);
    await change("ads-2", { status: "missing" });

    await expect(resolve([collection("ads")])).resolves.toMatchObject({
      members: [{ itemCount: 2, clipCount: 0, tooShortCount: 1 }],
      clips: [],
    });
  });

  it("gives a silent file and a TV episode, whatever the bucket is for", async () => {
    const { add, change, resolve } = await setup();
    await add("show", [22 * 60_000, 30_000]);
    await change("show-2", { has_audio: 0 });

    const { clips } = await resolve([single("show-1"), single("show-2")]);
    expect(clips.map((clip) => clip.mediaItemId)).toEqual(["show-1", "show-2"]);
  });

  it("gives the commercials of an automatic collection, though programming passes over them", async () => {
    const { db, add, change, resolve } = await setup();
    await add("ads", [30_000]);
    await change("ads-1", { effective_clip_type: "commercial" });
    await db
      .updateTable("media_collections")
      .set({
        maintenance_mode: "automatic",
        criterion: JSON.stringify({ kind: "folder", path: rootFixture.path }),
      })
      .execute();
    const [member] = await loadCollectionMembers(db, "ads");
    expect(member?.isPassedOver).toBe(true);

    await expect(resolve([collection("ads")])).resolves.toMatchObject({
      members: [{ clipCount: 1 }],
      clips: [{ mediaItemId: "ads-1" }],
    });
  });

  it("resolves each bucket from its own members, in the owner's order", async () => {
    const { db, add, fill } = await setup();
    await add("ads", [30_000]);
    await add("shorts", [5 * 60_000]);
    await add("empty", []);
    await fill("filler", [collection("shorts"), collection("ads")]);
    await fill("commercial", [collection("ads"), collection("empty")]);

    const resolved = await resolveBuckets(db, CHANNEL_ID);
    expect(
      resolved.map(({ bucket, clips }) => [
        bucket,
        clips.map((clip) => clip.mediaItemId),
      ]),
    ).toEqual([
      ["commercial", ["ads-1"]],
      ["filler", ["shorts-1", "ads-1"]],
      ["promo", []],
      ["bumper", []],
      ["station_id", []],
      ["infomercial", []],
    ]);
    expect(resolved[0]?.members[1]).toMatchObject({
      itemCount: 0,
      clipCount: 0,
      tooShortCount: 0,
    });
  });

  it("says which way each bumper faces, the same in every bucket that holds it", async () => {
    const { db, add, change, fill } = await setup();
    await add("bumpers", [5_000, 5_000, 5_000]);
    await change("bumpers-1", { bumper_direction: "out" });
    await change("bumpers-2", { bumper_direction: "in" });
    await fill("bumper", [collection("bumpers"), single("bumpers-1")]);
    await fill("filler", [single("bumpers-2")]);

    const directions = Object.fromEntries(
      (await resolveBuckets(db, CHANNEL_ID)).map(({ bucket, clips }) => [
        bucket,
        clips.map(({ mediaItemId, direction }) => [mediaItemId, direction]),
      ]),
    );
    expect(directions).toMatchObject({
      bumper: [
        ["bumpers-1", "out"],
        ["bumpers-2", "in"],
        ["bumpers-3", null],
      ],
      filler: [["bumpers-2", "in"]],
    });
  });

  it("reads only the buckets asked for", async () => {
    const { db, add, fill } = await setup();
    await add("ads", [30_000]);
    await add("bumpers", [5_000]);
    await fill("commercial", [collection("ads")]);
    await fill("bumper", [collection("bumpers")]);
    const all = await resolveBuckets(db, CHANNEL_ID);

    const only = await resolveBuckets(db, CHANNEL_ID, ["bumper"]);

    expect(only).toEqual(all.filter(({ bucket }) => bucket === "bumper"));
    expect(only[0]?.clips).toHaveLength(1);
  });

  it("reads as many statements for many members and files as for one", async () => {
    const { db, add, fill } = await setup();
    const statements = async () => {
      const counter = countQueries(db);
      await resolveBuckets(counter.db, CHANNEL_ID);
      return counter.count();
    };
    const itemIds = await add(
      "ads",
      Array.from({ length: 500 }, () => 30_000),
    );
    await add("more", [30_000]);
    await fill("commercial", [single("ads-1")]);
    const few = await statements();

    await fill("commercial", [
      collection("ads"),
      collection("more"),
      ...itemIds.map((id) => single(id)),
    ]);
    await expect(statements()).resolves.toBe(few);
  });

  it("gives the event loop a turn between reads of a large collection, and loses no file", async () => {
    const { db, fill, group } = await setup();
    const ids = Array.from({ length: 4_500 }, (_, index) => `spot-${index}`);
    await insertTitledItems(db, ids);
    await group("first", ids.slice(0, 3_000));
    await group("second", ids.slice(3_000));
    await fill("commercial", [collection("first"), collection("second")]);
    let turn = 0;
    const count = () => {
      turn += 1;
      if (turn < 1_000) setImmediate(count);
    };
    const turns: number[] = [];
    const counter = countQueries(db, () => turns.push(turn));
    setImmediate(count);

    const [resolved] = await resolveBuckets(counter.db, CHANNEL_ID);
    turn = 1_000;

    expect(resolved?.clips.map((clip) => clip.mediaItemId)).toEqual(ids);
    expect(turns[1]).toBeGreaterThan(turns[0]);
  });
});
