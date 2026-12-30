// Breaks and branding spec 0003 acceptance: what happens to a bucket when the
// catalog or a collection lets something go, over HTTP on the real composition.
import type { FastifyInstance } from "fastify";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { loadConfigurationRevision } from "../schedules/persistence/assignment-sources.js";
import { send, waitForMembers } from "../testing/api-requests.js";
import { putBucket } from "../testing/bucket-requests.js";
import {
  animeRootFixture,
  collectionFixture,
  minutesAfterFixtureTime,
  rootFixture,
  titledItemFixture,
} from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import {
  idOf,
  ROOT,
  scanThroughRoutes,
  startEnrichmentServer,
} from "../testing/enrichment-scan.js";
import { expectRefusal } from "../testing/refusal-details.js";
import {
  insertCollectionAssignment,
  insertCollectionOfItems,
  readOnlyScheduleState,
  readScheduleEntries,
} from "../testing/schedule-fixtures.js";
import { startScheduleScenarioServer } from "../testing/schedule-server.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const CHANNEL_ID = channelFixture.id;
const COMMERCIALS_URL = `/channels/${CHANNEL_ID}/buckets/commercial`;
/** The scenario's episode on the air, and one its channel plays later. */
const AIRING = "item-001";
const LATER = "item-003";

type Server = { server: FastifyInstance; db: Kysely<DatabaseSchema> };

function item(mediaItemId: string) {
  return { source: { kind: "media_item", mediaItemId }, hours: null };
}

function collection(mediaCollectionId: string) {
  return { source: { kind: "collection", mediaCollectionId }, hours: null };
}

/** Puts exactly `members` in the channel's Commercials. */
async function fill({ server }: Pick<Server, "server">, members: unknown[]) {
  const { status } = await putBucket(server, COMMERCIALS_URL, members);
  expect(status).toBe(200);
}

/** Reads what the channel's Commercials hold, as a write names it: without names and counts. */
async function commercials({ server }: Pick<Server, "server">) {
  const { body } = await send(server, "GET", `/channels/${CHANNEL_ID}/buckets`);
  const [bucket] = body as { members: { source: unknown; hours: unknown }[] }[];
  return bucket?.members.map(({ source, hours }) => ({ source, hours }));
}

/**
 * Ten minutes into a channel's first episode, with a collection `ads` of two
 * files, which the channel does not play, to put in its buckets.
 */
async function midEpisode() {
  const context = await startScheduleScenarioServer();
  await insertCollectionOfItems(context.db, "ads", [30_000, 30_000]);
  context.clock.set(minutesAfterFixtureTime(10));
  return context;
}

/**
 * Runs `act` and asserts it regenerated the channel once: the airing entry
 * stands as it was, and every later one is new. Returns how far the
 * configuration revision moved.
 */
async function expectRegenerated(
  db: Server["db"],
  act: () => Promise<unknown>,
) {
  const [airing, ...later] = await readScheduleEntries(db, CHANNEL_ID);
  const { schedule_revision: before } = await readOnlyScheduleState(db);
  const configuration = await loadConfigurationRevision(db, CHANNEL_ID);

  await act();

  const [kept, ...rebuilt] = await readScheduleEntries(db, CHANNEL_ID);
  expect(kept).toEqual(airing);
  expect(rebuilt.length).toBeGreaterThan(0);
  const old = new Set(later.map((entry) => entry.sequence_number));
  expect(rebuilt.filter((entry) => old.has(entry.sequence_number))).toEqual([]);
  await expect(readOnlyScheduleState(db)).resolves.toMatchObject({
    schedule_revision: before + 1,
  });
  return (await loadConfigurationRevision(db, CHANNEL_ID)) - configuration;
}

/** Asks for the removal of a target, or for its preview. */
function remove({ server }: Server, target: object, preview = "") {
  return send(server, "POST", `/catalog-removals${preview}`, { target });
}

describe("catalog removal and buckets", () => {
  it("takes a single file out of its bucket, counts the channel, and regenerates it", async () => {
    const context = await midEpisode();
    await fill(context, [item("ads-1"), item(LATER), item("ads-2")]);
    const target = { mediaItemIds: ["ads-1"] };

    await expect(remove(context, target, "/preview")).resolves.toMatchObject({
      status: 200,
      body: { affectedChannelIds: [CHANNEL_ID], channelsLeftUnschedulable: [] },
    });
    const moved = await expectRegenerated(context.db, async () => {
      await expect(remove(context, target)).resolves.toMatchObject({
        status: 200,
        body: { affectedChannelIds: [CHANNEL_ID] },
      });
    });

    expect(moved).toBe(1);
    await expect(commercials(context)).resolves.toEqual([
      item(LATER),
      item("ads-2"),
    ]);
  });

  it("takes out a file still on the air, so the bucket it reads can be saved again", async () => {
    const context = await midEpisode();
    await fill(context, [item(AIRING), item("ads-1")]);

    await expectRegenerated(context.db, () =>
      remove(context, { mediaItemIds: [AIRING] }),
    );

    const members = await commercials(context);
    expect(members).toEqual([item("ads-1")]);
    await fill(context, members ?? []);
  });

  it("takes out every file of a removed media root", async () => {
    const context = await midEpisode();
    const { db } = context;
    await db.insertInto("media_roots").values(animeRootFixture).execute();
    await db
      .insertInto("media_items")
      .values(
        ["spot-a", "spot-b"].map((id) =>
          titledItemFixture(id, { media_root_id: animeRootFixture.id }),
        ),
      )
      .execute();
    await fill(context, [item("spot-a"), item("ads-1"), item("spot-b")]);

    const moved = await expectRegenerated(db, async () => {
      await expect(
        remove(context, { mediaRootId: animeRootFixture.id }),
      ).resolves.toMatchObject({
        status: 200,
        body: { removedItemCount: 2, affectedChannelIds: [CHANNEL_ID] },
      });
    });

    expect(moved).toBe(1);
    await expect(commercials(context)).resolves.toEqual([item("ads-1")]);
  });

  it("regenerates a channel whose bucket holds a collection that loses a file", async () => {
    const context = await midEpisode();
    await fill(context, [collection("ads")]);

    const moved = await expectRegenerated(context.db, () =>
      remove(context, { mediaItemIds: ["ads-1"] }),
    );

    // What the bucket names is as it was.
    expect(moved).toBe(0);
    await expect(commercials(context)).resolves.toEqual([collection("ads")]);
  });
});

describe("collections and buckets", () => {
  it("deletes a collection only buckets hold, and takes it out of them", async () => {
    const context = await midEpisode();
    await fill(context, [collection("ads"), item("ads-2")]);

    const moved = await expectRegenerated(context.db, async () => {
      await expect(
        context.server.inject({
          method: "DELETE",
          url: "/media-collections/ads",
        }),
      ).resolves.toMatchObject({ statusCode: 204 });
    });

    expect(moved).toBe(1);
    await expect(commercials(context)).resolves.toEqual([item("ads-2")]);
  });

  it("still refuses to delete a collection a show plays, and leaves it in its bucket", async () => {
    const context = await midEpisode();
    const members = [collection(collectionFixture.id)];
    await fill(context, members);
    const before = await readScheduleEntries(context.db, CHANNEL_ID);

    const refused = await send(
      context.server,
      "DELETE",
      `/media-collections/${collectionFixture.id}`,
    );

    expect(refused.status).toBe(409);
    expectRefusal(refused.body, "media_collection_in_use", {
      mediaCollectionId: collectionFixture.id,
      channelIds: [CHANNEL_ID],
      reservations: [],
    });
    await expect(commercials(context)).resolves.toEqual(members);
    await expect(readScheduleEntries(context.db, CHANNEL_ID)).resolves.toEqual(
      before,
    );
  });

  it("regenerates when the owner edits what a collection in a bucket holds", async () => {
    const context = await midEpisode();
    await fill(context, [collection("ads")]);

    await expectRegenerated(context.db, () =>
      send(context.server, "PUT", "/media-collections/ads/items", {
        mediaItemIds: ["ads-2"],
      }),
    );
  });

  it("regenerates when an exclusion or a new criterion changes what one holds", async () => {
    const context = await midEpisode();
    const { server, db } = context;
    const created = await send(server, "POST", "/media-collections", {
      name: "Everything",
      criterion: {
        kind: "folder",
        mediaRootId: rootFixture.id,
        path: rootFixture.path,
      },
    });
    const { id } = created.body as { id: string };
    await fill(context, [collection(id)]);

    await expectRegenerated(db, () =>
      send(server, "PUT", `/media-collections/${id}/exclusions/ads-1`),
    );
    await expectRegenerated(db, () =>
      send(server, "PATCH", `/media-collections/${id}`, {
        criterion: { kind: "series", tmdbId: 1 },
      }),
    );
    await waitForMembers(server, id, [], 0);
  });

  it("regenerates when a scan adds a file to a folder collection in a bucket", async () => {
    const files = ["Shows/long.mkv", "Ads/soap.mkv"];
    // Long enough that a schedule of this one program stays small.
    const durations = new Map([["Shows/long.mkv", 2 * 3_600_000]]);
    const context = await startEnrichmentServer({ files, durations });
    const { server, db, dependencies } = context;
    await scanThroughRoutes(server);
    const show = await send(server, "POST", "/media-collections", {
      name: "Shows",
      mediaItemIds: [await idOf(server, "Shows/long.mkv")],
    });
    const ads = await send(server, "POST", "/media-collections", {
      name: "Ads",
      criterion: {
        kind: "folder",
        mediaRootId: rootFixture.id,
        path: `${ROOT}/Ads`,
      },
    });
    const adsId = (ads.body as { id: string }).id;
    await db.insertInto("channels").values(channelFixture).execute();
    await insertCollectionAssignment(db, {
      mediaCollectionId: (show.body as { id: string }).id,
    });
    await fill(context, [collection(adsId)]);
    await dependencies.collectionMaintenance.request();

    files.push("Ads/cereal.mkv");
    await expectRegenerated(db, async () => {
      await scanThroughRoutes(server);
      await dependencies.collectionMaintenance.request();
    });

    await waitForMembers(
      server,
      adsId,
      [
        await idOf(server, "Ads/cereal.mkv"),
        await idOf(server, "Ads/soap.mkv"),
      ],
      0,
    );
  });
});
