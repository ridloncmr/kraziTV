import type { Insertable } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import { BreakSettingsRepository } from "../../break-settings/break-settings-repository.js";
import type { ChannelBreakSettings } from "../../break-settings/contracts.js";
import type { MediaItemTable } from "../../database/schema/media-item-table.js";
import { insertMembers } from "../../media-collections/persistence/collection-rows.js";
import { loadCollectionMembers } from "../../schedules/persistence/assignment-sources.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  collectionMember,
  itemMember,
  replaceBucket,
} from "../../testing/bucket-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import { insertCollectionOfItems } from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { BUCKETS, type Bucket, type BucketMember } from "../contracts.js";
import { resolveBuckets } from "./resolve-buckets.js";

afterEach(cleanUpTestEnvironment);

const CHANNEL_ID = channelFixture.id;
const LATE_NIGHT = { startMinute: 22 * 60, endMinute: 4 * 60 };
const MORNING = { startMinute: 6 * 60, endMinute: 9 * 60 };

// One channel whose buckets are written as the routes write them, over files
// the test names: `add("ads", [30_000])` makes the collection `ads` of `ads-1`.
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  const change = (id: string, values: Partial<Insertable<MediaItemTable>>) =>
    db.updateTable("media_items").set(values).where("id", "=", id).execute();
  const fill = (bucket: Bucket, members: BucketMember[]) =>
    replaceBucket(db, CHANNEL_ID, bucket, members);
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
      resolve([
        collectionMember("late", LATE_NIGHT),
        collectionMember("ads", MORNING),
      ]),
    ).resolves.toEqual({
      bucket: "commercial",
      members: [
        {
          ...collectionMember("late", LATE_NIGHT),
          name: "late",
          itemCount: 1,
          clipCount: 1,
          tooShortCount: 0,
        },
        {
          ...collectionMember("ads", MORNING),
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
      [collectionMember("ads", LATE_NIGHT), itemMember("ads-1")],
      [itemMember("ads-1"), collectionMember("ads", LATE_NIGHT)],
    ]) {
      await expect(resolve(members)).resolves.toMatchObject({ clips: always });
    }
  });

  it("keeps a clip as long as the prepare lead and leaves out any shorter one", async () => {
    const { add, resolve } = await setup();
    await add("bumpers", [3_000, 2_999, 2_000]);

    await expect(resolve([collectionMember("bumpers")])).resolves.toMatchObject(
      {
        members: [{ itemCount: 3, clipCount: 1, tooShortCount: 2 }],
        clips: [{ mediaItemId: "bumpers-1" }],
      },
    );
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

      const resolved = await resolve([
        collectionMember("ads"),
        itemMember("ads-3"),
      ]);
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

    await expect(resolve([collectionMember("ads")])).resolves.toMatchObject({
      members: [{ itemCount: 2, clipCount: 0, tooShortCount: 1 }],
      clips: [],
    });
  });

  it("gives a silent file and a TV episode, whatever the bucket is for", async () => {
    const { add, change, resolve } = await setup();
    await add("show", [22 * 60_000, 30_000]);
    await change("show-2", { has_audio: 0 });

    const { clips } = await resolve([
      itemMember("show-1"),
      itemMember("show-2"),
    ]);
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

    await expect(resolve([collectionMember("ads")])).resolves.toMatchObject({
      members: [{ clipCount: 1 }],
      clips: [{ mediaItemId: "ads-1" }],
    });
  });

  it("resolves each bucket from its own members, in the owner's order", async () => {
    const { db, add, fill } = await setup();
    await add("ads", [30_000]);
    await add("shorts", [5 * 60_000]);
    await add("empty", []);
    await fill("filler", [collectionMember("shorts"), collectionMember("ads")]);
    await fill("commercial", [
      collectionMember("ads"),
      collectionMember("empty"),
    ]);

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
    await fill("bumper", [
      collectionMember("bumpers"),
      itemMember("bumpers-1"),
    ]);
    await fill("filler", [itemMember("bumpers-2")]);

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

  describe("the infomercial window", () => {
    const HOUR_MS = 60 * 60_000;

    /** Fills Infomercials alone, on a channel whose window is as given. */
    async function resolveInfomercials(
      { db, fill }: Awaited<ReturnType<typeof setup>>,
      members: BucketMember[],
      window?: Partial<ChannelBreakSettings>,
    ) {
      if (window !== undefined) {
        await new BreakSettingsRepository(db).change(
          db,
          CHANNEL_ID,
          window,
          FIXTURE_TIME,
        );
      }
      await fill("infomercial", members);
      const [resolved] = await resolveBuckets(db, CHANNEL_ID, ["infomercial"]);
      return resolved;
    }

    it("comes from a program exactly as long as it, though others are too long or too short", async () => {
      const catalog = await setup();
      await catalog.add("paid", [3 * HOUR_MS, 3 * HOUR_MS + 1, 999, 1_000]);
      await catalog.add("long", [4 * HOUR_MS]);

      await expect(
        resolveInfomercials(catalog, [
          collectionMember("paid"),
          itemMember("long-1"),
        ]),
      ).resolves.toMatchObject({
        givesWindow: true,
        members: [
          {
            itemCount: 4,
            clipCount: 2,
            // Both are under the prepare lead; one is under the floor too.
            tooShortCount: 2,
            tooLongForWindowCount: 1,
            underDurationFloorCount: 1,
          },
          { tooLongForWindowCount: 1, underDurationFloorCount: 0 },
        ],
      });
    });

    it.each([
      ["nothing", [], {}],
      [
        "only a clip under the duration floor",
        [999],
        { tooLongForWindowCount: 0, underDurationFloorCount: 1 },
      ],
      [
        "only a program longer than it",
        [3 * HOUR_MS + 1],
        { tooLongForWindowCount: 1, underDurationFloorCount: 0 },
      ],
      // Playable for a second or two, which no bucket airs (ADR 0025).
      [
        "only a clip under the prepare lead",
        [2_000],
        { tooLongForWindowCount: 0, underDurationFloorCount: 0 },
      ],
    ])("does not exist for a bucket holding %s", async (_, lengths, counts) => {
      const catalog = await setup();
      await catalog.add("paid", lengths);

      await expect(
        resolveInfomercials(catalog, [collectionMember("paid")]),
      ).resolves.toMatchObject({ givesWindow: false, members: [counts] });
    });

    it("exists whatever hours its members keep, even none of its own", async () => {
      const catalog = await setup();
      await catalog.add("paid", [HOUR_MS]);

      await expect(
        resolveInfomercials(catalog, [collectionMember("paid", MORNING)]),
      ).resolves.toMatchObject({ givesWindow: true });
    });

    it("could air each file that fits it once, and leaves the rest among the clips", async () => {
      const catalog = await setup();
      await catalog.add("paid", [4 * HOUR_MS, HOUR_MS]);

      const resolved = await resolveInfomercials(catalog, [
        collectionMember("paid"),
        itemMember("paid-1"),
        itemMember("paid-2"),
      ]);

      const ids = (clips: { mediaItemId: string }[] | undefined) =>
        clips?.map(({ mediaItemId }) => mediaItemId);
      expect(ids(resolved?.clipsInWindow)).toEqual(["paid-2"]);
      expect(ids(resolved?.clips)).toEqual(["paid-1", "paid-2"]);
    });

    it("counts no missing file against its member", async () => {
      const catalog = await setup();
      await catalog.add("paid", [999, 4 * HOUR_MS]);
      await catalog.change("paid-1", { status: "missing" });
      await catalog.change("paid-2", { status: "missing" });

      await expect(
        resolveInfomercials(catalog, [collectionMember("paid")]),
      ).resolves.toMatchObject({
        givesWindow: false,
        members: [{ tooLongForWindowCount: 0, underDurationFloorCount: 0 }],
      });
    });

    it("is as long as the channel's own From and To make it, across midnight too", async () => {
      const catalog = await setup();
      await catalog.add("paid", [2 * HOUR_MS]);
      const members = [collectionMember("paid")];

      await expect(
        resolveInfomercials(catalog, members, {
          infomercialStartMinute: 23 * 60 + 30,
          infomercialEndMinute: 60,
        }),
      ).resolves.toMatchObject({ givesWindow: false });
      await expect(
        resolveInfomercials(catalog, members, { infomercialEndMinute: 90 }),
      ).resolves.toMatchObject({ givesWindow: true });
    });

    it("is said of no other bucket", async () => {
      const { db, add, fill } = await setup();
      await add("paid", [30 * 60_000]);
      for (const bucket of BUCKETS) {
        await fill(bucket, [collectionMember("paid")]);
      }

      const all = await resolveBuckets(db, CHANNEL_ID);
      const plain = { ...all[0], bucket: expect.any(String) as string };

      expect(all.at(-1)).toMatchObject({
        bucket: "infomercial",
        givesWindow: true,
      });
      expect(Object.keys(all[0]).sort()).toEqual([
        "bucket",
        "clips",
        "members",
      ]);
      expect(Object.keys(all[0].members[0]).sort()).toEqual([
        "clipCount",
        "hours",
        "itemCount",
        "name",
        "source",
        "tooShortCount",
      ]);
      for (const other of all.slice(0, -1)) expect(other).toEqual(plain);
    });
  });

  it("reads only the buckets asked for", async () => {
    const { db, add, fill } = await setup();
    await add("ads", [30_000]);
    await add("bumpers", [5_000]);
    await fill("commercial", [collectionMember("ads")]);
    await fill("bumper", [collectionMember("bumpers")]);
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
    await fill("commercial", [itemMember("ads-1")]);
    const few = await statements();

    await fill("commercial", [
      collectionMember("ads"),
      collectionMember("more"),
      ...itemIds.map((id) => itemMember(id)),
    ]);
    await expect(statements()).resolves.toBe(few);
  });

  it("gives the event loop a turn between reads of a large collection, and loses no file", async () => {
    const { db, fill, group } = await setup();
    const ids = Array.from({ length: 4_500 }, (_, index) => `spot-${index}`);
    await insertTitledItems(db, ids);
    await group("first", ids.slice(0, 3_000));
    await group("second", ids.slice(3_000));
    await fill("commercial", [
      collectionMember("first"),
      collectionMember("second"),
    ]);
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
