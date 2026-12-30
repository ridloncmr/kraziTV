import type { ClipType } from "@krazitv/media";
import type { PlaybackMode } from "@krazitv/krazi-brain";
import { afterEach, describe, expect, it } from "vitest";

import { storedCriterion } from "../media-collections/criteria/collection-criterion.js";
import { send, typeFiles } from "../testing/api-requests.js";
import { putBucket } from "../testing/bucket-requests.js";
import { itemAssignment } from "../testing/assignment-bodies.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "../testing/catalog-fixtures.js";
import {
  answerSuggestions,
  namedGroup,
} from "../testing/clip-type-suggestions.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { episodeFacts, movieFacts } from "../testing/collection-fixtures.js";
import { saveReservation } from "../testing/reservation-fixtures.js";
import { startScheduleScenarioServer } from "../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const T0 = FIXTURE_TIME;
const CHANNEL_URL = `/channels/${channelFixture.id}`;
const COLLECTION_URL = `/media-collections/${collectionFixture.id}`;
const [ONE, TWO, THREE, FOUR, FIVE, SIX] = [1, 2, 3, 4, 5, 6].map(
  (number) => `item-00${number}`,
) as [string, string, string, string, string, string];

type Mode = "automatic" | "manual";

/**
 * Boots a server whose channel plays six ten-minute files in saved order from
 * one collection, automatic from the folder holding them unless told otherwise,
 * and generates its schedule.
 */
async function startServer(
  mode: Mode = "automatic",
  source: PlaybackMode | null = "chronological",
) {
  const context = await startScheduleScenarioServer({
    items: Array(6).fill({ durationMs: 10 * MINUTE }),
    source,
  });
  const { db, server } = context;
  if (mode === "automatic") {
    await db
      .updateTable("media_collections")
      .set({
        maintenance_mode: "automatic",
        criterion: storedCriterion({ kind: "folder", path: "/media/movies" }),
      })
      .execute();
  }
  if (source !== null) {
    await context.dependencies.schedules.regenerate(
      channelFixture.id,
      server.log,
    );
  }
  return context;
}

type Context = Awaited<ReturnType<typeof startServer>>;

/** The next `count` files the channel airs from `from`, by ID. */
async function airing({ db }: Context, from: number, count: number) {
  const entries = await db
    .selectFrom("schedule_entries")
    .select("media_item_id")
    .where("ends_at", ">", from)
    .orderBy("starts_at")
    .limit(count)
    .execute();
  return entries.map((entry) => entry.media_item_id);
}

/** The channel's entry on the air at `now`, as stored. */
async function onAir({ db }: Context, now: number) {
  return db
    .selectFrom("schedule_entries")
    .selectAll()
    .where("starts_at", "<=", now)
    .where("ends_at", ">", now)
    .executeTakeFirstOrThrow();
}

/** The channel's schedule revision, which any regeneration advances. */
async function revision({ db }: Context) {
  const state = await db
    .selectFrom("channel_schedule_states")
    .select("schedule_revision")
    .executeTakeFirstOrThrow();
  return state.schedule_revision;
}

describe("a clip an automatic collection picked up", () => {
  it("leaves the schedule once typed, after the program on the air, without moving progress", async () => {
    const context = await startServer();
    // The fourth is on the air; it and the two before it become filler.
    const now = T0 + 35 * MINUTE;
    context.clock.set(now);
    const before = await onAir(context, now);
    expect(before.media_item_id).toBe(FOUR);

    await typeFiles(context.server, [TWO, THREE, FOUR], "filler");

    await expect(onAir(context, now)).resolves.toEqual(before);
    await expect(airing(context, now, 6)).resolves.toEqual([
      FOUR,
      FIVE,
      SIX,
      ONE,
      FIVE,
      SIX,
    ]);
    // Membership stays, so a bucket can still use it.
    const members = await send(
      context.server,
      "GET",
      `${COLLECTION_URL}/items`,
    );
    expect(members.body).toHaveLength(6);
  });

  it("leaves the schedule when its folder is typed", async () => {
    const context = await startServer();
    context.clock.set(T0 + MINUTE);

    await send(context.server, "PUT", "/media-items/folder/clip-type", {
      mediaRootId: rootFixture.id,
      path: rootFixture.path,
      clipType: "commercial",
    });

    await expect(airing(context, T0 + MINUTE, 6)).resolves.toEqual([ONE]);
  });

  it("leaves the schedule when the type suggested for it is accepted", async () => {
    const context = await startServer();
    context.clock.set(T0 + MINUTE);
    const folder = `${rootFixture.path}/Promos`;
    const path = `${folder}/tease.mkv`;
    await context.db
      .updateTable("media_items")
      .set({ path, path_key: path })
      .where("id", "=", TWO)
      .execute();

    const accepted = await answerSuggestions(
      context.server,
      "accept",
      namedGroup(folder),
    );

    expect(accepted.body).toEqual({ acceptedItemCount: 1 });
    await expect(airing(context, T0 + MINUTE, 3)).resolves.toEqual([
      ONE,
      THREE,
      FOUR,
    ]);
  });

  it("comes back in its own place once it is a show again", async () => {
    const context = await startServer();
    await typeFiles(context.server, [FOUR, SIX], "filler");
    // One, two, three, and now the fifth.
    context.clock.set(T0 + 35 * MINUTE);

    await typeFiles(context.server, [FOUR, SIX], "show");

    await expect(airing(context, T0 + 35 * MINUTE, 6)).resolves.toEqual([
      FIVE,
      SIX,
      ONE,
      TWO,
      THREE,
      FOUR,
    ]);
  });

  it.each(["episode", "release", "random"] as const)(
    "is passed over in %s order too",
    async (playbackMode) => {
      const context = await startServer("automatic", playbackMode);
      context.clock.set(T0 + MINUTE);

      await typeFiles(context.server, [TWO, FIVE], "bumper");

      const upcoming = await airing(context, T0 + 11 * MINUTE, 100);
      expect(new Set(upcoming)).toEqual(new Set([ONE, THREE, FOUR, SIX]));
    },
  );

  it("is not scheduled when its criterion matches it later", async () => {
    const context = await startServer();
    await context.db
      .insertInto("media_items")
      .values(
        titledItemFixture("gag-reel", {
          path: "/media/movies/item-002-gag-reel.mkv",
          path_key: "/media/movies/item-002-gag-reel.mkv",
          duration_ms: 10 * MINUTE,
          clip_type: "filler",
          effective_clip_type: "filler",
        }),
      )
      .execute();

    await context.dependencies.collectionMaintenance.request();

    const status = await send(
      context.server,
      "GET",
      `${COLLECTION_URL}/status`,
    );
    expect(status.body).toMatchObject({ memberCount: 7, schedulableCount: 6 });
    const upcoming = await airing(context, T0, 100);
    expect(upcoming).not.toContain("gag-reel");
    expect(upcoming.slice(0, 7)).toEqual([
      ONE,
      TWO,
      THREE,
      FOUR,
      FIVE,
      SIX,
      ONE,
    ]);
  });

  it("airs once the owner converts the collection to manual, after the program on the air", async () => {
    const context = await startServer();
    await typeFiles(context.server, [TWO, THREE], "filler");
    const now = T0 + MINUTE;
    context.clock.set(now);
    const before = await onAir(context, now);

    await send(context.server, "POST", `${COLLECTION_URL}/conversion`);

    await expect(onAir(context, now)).resolves.toEqual(before);
    await expect(airing(context, now, 4)).resolves.toEqual([
      ONE,
      TWO,
      THREE,
      FOUR,
    ]);
  });
});

describe("what regenerates nothing", () => {
  it("converting a collection with no clip in it", async () => {
    const context = await startServer();
    await typeFiles(context.server, [TWO], "infomercial");
    const before = await revision(context);

    await send(context.server, "POST", `${COLLECTION_URL}/conversion`);

    await expect(revision(context)).resolves.toBe(before);
  });

  it.each<[string, ClipType, ClipType]>([
    ["a show made an infomercial, which is a program", "show", "infomercial"],
    ["a clip made another kind of clip", "commercial", "filler"],
  ])("%s", async (_label, from, to) => {
    const context = await startServer();
    await typeFiles(context.server, [TWO], from);
    const before = await revision(context);

    await typeFiles(context.server, [TWO], to);

    await expect(revision(context)).resolves.toBe(before);
  });

  it("typing a file the owner put in a manual collection, which still airs", async () => {
    const context = await startServer("manual");
    const before = await revision(context);

    await typeFiles(context.server, [TWO], "filler");

    await expect(revision(context)).resolves.toBe(before);
    await expect(airing(context, T0, 3)).resolves.toEqual([ONE, TWO, THREE]);
  });

  it("typing a file of, or converting, an automatic collection only a bucket holds", async () => {
    const context = await startServer("manual");
    const { server } = context;
    const created = await send(server, "POST", "/media-collections", {
      name: "Ads",
      criterion: {
        kind: "folder",
        mediaRootId: rootFixture.id,
        path: rootFixture.path,
      },
    });
    const { id } = created.body as { id: string };
    const filled = await putBucket(
      server,
      `${CHANNEL_URL}/buckets/commercial`,
      [
        {
          source: { kind: "collection", mediaCollectionId: id },
          hours: null,
        },
      ],
    );
    expect(filled.status).toBe(200);
    const before = await revision(context);

    await typeFiles(server, [TWO], "commercial");
    await expect(revision(context)).resolves.toBe(before);

    const converted = await send(
      server,
      "POST",
      `/media-collections/${id}/conversion`,
    );
    expect(converted.body).toMatchObject({ maintenanceMode: "manual" });
    await expect(revision(context)).resolves.toBe(before);
  });
});

describe("what the owner is told", () => {
  it("counts it apart from missing files, in the collection's status and on its card", async () => {
    const { server, db } = await startServer();
    await typeFiles(server, [TWO, THREE], "filler");
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "in", [THREE, FOUR])
      .execute();

    const status = await send(server, "GET", `${COLLECTION_URL}/status`);
    const list = await send(server, "GET", "/media-collections");

    expect(status.body).toEqual({
      schedulable: true,
      memberCount: 6,
      schedulableCount: 3,
      passedOverCount: 2,
      missingCount: 1,
      couldNotReadCount: 0,
      tooShortCount: 0,
    });
    expect(list.body).toMatchObject([
      { memberCount: 6, missingCount: 1, clipTypes: ["show", "filler"] },
    ]);
  });

  it("leaves it out of the order a show's preview lists", async () => {
    const { server } = await startServer("automatic", "episode");
    await typeFiles(server, [TWO], "filler");
    const [assignment] = (
      await send(server, "GET", `${CHANNEL_URL}/programming-assignments`)
    ).body as { id: string }[];

    const preview = await send(
      server,
      "GET",
      `${CHANNEL_URL}/programming-assignments/${assignment?.id}/preview?mediaCollectionId=${collectionFixture.id}`,
    );

    const { ordered } = preview.body as { ordered: { mediaItemId: string }[] };
    expect(ordered.map(({ mediaItemId }) => mediaItemId)).toEqual([
      ONE,
      THREE,
      FOUR,
      FIVE,
      SIX,
    ]);
  });

  it("says a show of nothing but clips cannot air, and plays the channel's other show", async () => {
    const context = await startServer();
    const { server, db } = context;
    await db
      .insertInto("media_items")
      .values(titledItemFixture("movie", { duration_ms: 60 * MINUTE }))
      .execute();
    await send(
      server,
      "POST",
      `${CHANNEL_URL}/programming-assignments`,
      itemAssignment("movie"),
    );

    await typeFiles(server, [ONE, TWO, THREE, FOUR, FIVE, SIX], "commercial");

    const preview = await send(
      server,
      "GET",
      `${CHANNEL_URL}/programming-preview`,
    );
    expect(JSON.stringify(preview.body)).toContain("no_schedulable_members");
    await expect(airing(context, T0 + 10 * MINUTE, 2)).resolves.toEqual([
      "movie",
      "movie",
    ]);
  });

  it("suggests a stretch from the programs alone", async () => {
    const { server, db } = await startServer("automatic", null);
    await db
      .insertInto("content_facts")
      .values([movieFacts(ONE, null, null), episodeFacts(TWO, 2316, 1, 1)])
      .execute();
    await typeFiles(server, [TWO, THREE, FOUR, FIVE, SIX], "filler");
    const url = `/programming-assignments/stretch-suggestion?mediaCollectionIds=${collectionFixture.id}`;

    const automatic = await send(server, "GET", url);
    await send(server, "POST", `${COLLECTION_URL}/conversion`);
    const manual = await send(server, "GET", url);

    expect(automatic.body).toMatchObject({ contentKind: "movies" });
    expect(manual.body).toMatchObject({ contentKind: null });
  });
});

describe("a reservation", () => {
  it("passes over it in a collection, in order and from the beginning, but airs one the owner listed", async () => {
    const { server } = await startServer();
    await typeFiles(server, [ONE, THREE], "filler");
    const startsAt = new Date(T0 + 24 * 60 * MINUTE).toISOString();
    const endsAt = new Date(T0 + 25 * 60 * MINUTE).toISOString();
    const reserved = async (source: object) => {
      const { body } = await send(
        server,
        "POST",
        `${CHANNEL_URL}/reservations/preview`,
        { startsAt, endsAt, source },
      );
      return JSON.stringify(body);
    };
    const mediaCollectionId = collectionFixture.id;

    const inOrder = await reserved({
      kind: "collection",
      mediaCollectionId,
      playbackMode: "chronological",
    });
    const fromBeginning = await reserved({
      kind: "collection_from_beginning",
      mediaCollectionId,
      playbackMode: "chronological",
    });
    const listed = await reserved({
      kind: "media_items",
      mediaItemIds: [ONE],
    });

    for (const preview of [inOrder, fromBeginning]) {
      expect(preview).toContain(FIVE);
      expect(preview).not.toContain(ONE);
      expect(preview).not.toContain(THREE);
    }
    expect(listed).toContain(ONE);
  });

  it("regenerates its channel when a file in its collection becomes a clip", async () => {
    const context = await startServer("automatic", null);
    const { server, db } = context;
    await db
      .insertInto("media_items")
      .values(titledItemFixture("movie", { duration_ms: 60 * MINUTE }))
      .execute();
    await send(
      server,
      "POST",
      `${CHANNEL_URL}/programming-assignments`,
      itemAssignment("movie"),
    );
    const startsAt = T0 + 120 * MINUTE;
    const saved = await saveReservation(
      server,
      "POST",
      `${CHANNEL_URL}/reservations`,
      {
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(startsAt + 60 * MINUTE).toISOString(),
        source: {
          kind: "collection",
          mediaCollectionId: collectionFixture.id,
          playbackMode: "chronological",
        },
      },
    );
    expect(saved.status).toBe(201);
    await expect(airing(context, startsAt, 2)).resolves.toEqual([ONE, TWO]);

    await typeFiles(server, [ONE], "filler");

    await expect(airing(context, startsAt, 2)).resolves.toEqual([TWO, THREE]);
  });
});
