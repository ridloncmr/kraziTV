import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { send } from "../../testing/api-requests.js";
import { putBucket } from "../../testing/bucket-requests.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  minutesAfterFixtureTime,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { expectRefusal } from "../../testing/refusal-details.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
  readScheduleEntries,
} from "../../testing/schedule-fixtures.js";
import { startScheduleScenarioServer } from "../../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const CHANNEL_ID = channelFixture.id;
const BATCH_URL = "/media-items/bumper-directions/batch";

/** A server airing its first episode, 22 minutes long, with an `ids` collection of four bumpers. */
async function midEpisode() {
  const context = await startScheduleScenarioServer();
  await insertCollectionOfItems(
    context.db,
    "ids",
    [5_000, 6_000, 7_000, 8_000],
  );
  context.clock.set(minutesAfterFixtureTime(10));
  return context;
}

/** Adds a channel airing the episodes too, and generates its schedule. */
async function addChannel(
  { server, db }: { server: FastifyInstance; db: Kysely<DatabaseSchema> },
  id: string,
  number: string,
) {
  await db
    .insertInto("channels")
    .values({ ...channelFixture, id, number })
    .execute();
  await insertCollectionAssignment(db, {
    id: `${id}-assignment`,
    channelId: id,
    mediaCollectionId: collectionFixture.id,
  });
  await send(server, "POST", `/channels/${id}/schedule/generate`);
}

function fill(
  server: FastifyInstance,
  channelId: string,
  bucket: string,
  sources: object[],
) {
  return putBucket(
    server,
    `/channels/${channelId}/buckets/${bucket}`,
    sources.map((source) => ({ source })),
  );
}

const collectionSource = { kind: "collection", mediaCollectionId: "ids" };

function itemSource(mediaItemId: string) {
  return { kind: "media_item", mediaItemId };
}

function face(
  server: FastifyInstance,
  mediaItemIds: string[],
  bumperDirection: unknown,
) {
  return send(server, "POST", BATCH_URL, { mediaItemIds, bumperDirection });
}

async function readDirections(db: Kysely<DatabaseSchema>) {
  const rows = await db
    .selectFrom("media_items")
    .select(["id", "bumper_direction"])
    .where("id", "like", "ids-%")
    .orderBy("id")
    .execute();
  return rows.map((row) => row.bumper_direction);
}

async function readRevision(db: Kysely<DatabaseSchema>, channelId: string) {
  const state = await db
    .selectFrom("channel_schedule_states")
    .select("schedule_revision")
    .where("channel_id", "=", channelId)
    .executeTakeFirstOrThrow();
  return state.schedule_revision;
}

describe("POST /media-items/bumper-directions/batch", () => {
  it("sets, changes, and clears many clips' direction, counting those that changed", async () => {
    const { server, db } = await midEpisode();

    for (const [ids, direction, changed, stored] of [
      [["ids-1", "ids-2", "ids-3"], "out", 3, ["out", "out", "out", null]],
      [["ids-2", "ids-1"], "in", 2, ["in", "in", "out", null]],
      [["ids-1", "ids-3"], "in", 1, ["in", "in", "in", null]],
      [["ids-1", "ids-2", "ids-4"], null, 2, [null, null, "in", null]],
    ] as const) {
      await expect(face(server, [...ids], direction)).resolves.toEqual({
        status: 200,
        body: { changedItemCount: changed },
      });
      await expect(readDirections(db)).resolves.toEqual(stored);
    }
    await expect(
      send(server, "GET", "/media-items/ids-3"),
    ).resolves.toMatchObject({ body: { bumperDirection: "in" } });
    await expect(
      send(server, "GET", "/media-items/ids-1"),
    ).resolves.toMatchObject({ body: { bumperDirection: null } });
  });

  it("saves a list longer than one statement's worth", async () => {
    const { server, db } = await midEpisode();
    const ids = Array.from({ length: 1_100 }, (_, index) => `many-${index}`);
    await insertTitledItems(db, ids);

    await expect(face(server, ids, "out")).resolves.toMatchObject({
      body: { changedItemCount: 1_100 },
    });

    const { count } = await db
      .selectFrom("media_items")
      .select((eb) => eb.fn.countAll<number>().as("count"))
      .where("bumper_direction", "=", "out")
      .executeTakeFirstOrThrow();
    expect(count).toBe(1_100);
  });

  it("refuses unknown and removed items, and writes nothing", async () => {
    const { server, db } = await midEpisode();
    await db
      .updateTable("media_items")
      .set({ removed_at: FIXTURE_TIME })
      .where("id", "=", "ids-2")
      .execute();

    const { status, body } = await face(
      server,
      ["ids-1", "gone", "ids-2"],
      "out",
    );

    expect(status).toBe(400);
    expectRefusal(body, "media_item_not_found", {
      mediaItemIds: ["gone", "ids-2"],
    });
    await expect(readDirections(db)).resolves.toEqual([null, null, null, null]);
  });

  it.each([
    ["an unknown direction", ["ids-1"], "either", "bumperDirection"],
    ["no direction", ["ids-1"], undefined, "bumperDirection"],
    ["no items", [], "out", "mediaItemIds"],
    ["an item twice", ["ids-1", "ids-1"], "out", "mediaItemIds"],
  ])("refuses %s", async (_, ids, direction, path) => {
    const { server, db } = await midEpisode();

    await expect(face(server, ids, direction)).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request", fields: [{ path }] } },
    });
    await expect(readDirections(db)).resolves.toEqual([null, null, null, null]);
  });

  it("regenerates each channel with a changed clip among its bumpers and no other, never touching the airing entry", async () => {
    const context = await midEpisode();
    const { server, db } = context;
    await addChannel(context, "single", "70");
    await addChannel(context, "other-bumper", "71");
    await addChannel(context, "other-bucket", "72");
    await fill(server, CHANNEL_ID, "bumper", [collectionSource]);
    await fill(server, "single", "bumper", [itemSource("ids-2")]);
    await fill(server, "other-bumper", "bumper", [itemSource("ids-3")]);
    await fill(server, "other-bucket", "filler", [collectionSource]);
    const channels = [CHANNEL_ID, "single", "other-bumper", "other-bucket"];
    const revisions = () =>
      Promise.all(channels.map((id) => readRevision(db, id)));
    const before = await revisions();
    const [airing] = await readScheduleEntries(db, CHANNEL_ID);

    await face(server, ["ids-1", "ids-2"], "out");

    const after = await revisions();
    expect(after.map((revision, index) => revision - before[index])).toEqual([
      1, 1, 0, 0,
    ]);
    const [stillAiring] = await readScheduleEntries(db, CHANNEL_ID);
    expect(stillAiring).toEqual(airing);

    // The same direction again changes nothing.
    await expect(
      face(server, ["ids-1", "ids-2"], "out"),
    ).resolves.toMatchObject({ body: { changedItemCount: 0 } });
    await expect(revisions()).resolves.toEqual(after);
  });
});

describe("GET /channels/:id/buckets/bumper/clips", () => {
  it("pages through the bucket's clips, each once, as media items with their direction", async () => {
    const { server, db } = await midEpisode();
    await insertCollectionOfItems(db, "ads", [30_000]);
    await fill(server, CHANNEL_ID, "commercial", [itemSource("ads-1")]);
    // `ids-3` is held twice, and `ids-2` cannot air.
    await fill(server, CHANNEL_ID, "bumper", [
      itemSource("ids-3"),
      collectionSource,
    ]);
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "ids-2")
      .execute();
    await face(server, ["ids-3"], "in");
    const page = (query: string) =>
      send(
        server,
        "GET",
        `/channels/${CHANNEL_ID}/buckets/bumper/clips${query}`,
      );
    const [ids3, ids1, ids4] = await Promise.all(
      ["ids-3", "ids-1", "ids-4"].map(
        async (id) => (await send(server, "GET", `/media-items/${id}`)).body,
      ),
    );
    expect(ids3).toMatchObject({
      title: "ids-3",
      durationMs: 7_000,
      bumperDirection: "in",
    });

    await expect(page("?limit=2")).resolves.toEqual({
      status: 200,
      body: { items: [ids3, ids1], total: 3 },
    });
    await expect(page("?limit=2&offset=2")).resolves.toEqual({
      status: 200,
      body: { items: [ids4], total: 3 },
    });
    await expect(page("")).resolves.toMatchObject({
      body: { items: [ids3, ids1, ids4], total: 3 },
    });
    await expect(page("?offset=3")).resolves.toMatchObject({
      body: { items: [], total: 3 },
    });
    await expect(page("?limit=0")).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
  });

  it("lists nothing for an empty bucket, and refuses an unknown channel", async () => {
    const { server } = await midEpisode();

    await expect(
      send(server, "GET", `/channels/${CHANNEL_ID}/buckets/bumper/clips`),
    ).resolves.toEqual({ status: 200, body: { items: [], total: 0 } });

    const { status, body } = await send(
      server,
      "GET",
      "/channels/missing/buckets/bumper/clips",
    );
    expect(status).toBe(404);
    expectRefusal(body, "channel_not_found", { channelId: "missing" });
  });
});
