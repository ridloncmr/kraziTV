import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { insertMembers } from "../media-collections/persistence/collection-rows.js";
import { send } from "../testing/api-requests.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../testing/catalog-fixtures.js";
import { seedEpisodes } from "../testing/collection-fixtures.js";
import {
  ALIEN_PATH,
  correct,
  idOf,
  scannedWithFirefly,
  scanThroughRoutes,
} from "../testing/enrichment-scan.js";
import { manualClock } from "../testing/manual-clock.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../testing/test-environment.js";
import { SourceHintRepository } from "./source-hint-repository.js";

afterEach(cleanUpTestEnvironment);

const OFFICE = 2316;
const BATCH_URL = "/media-items/source-hints/batch";
const DEFAULTS = { interlaced: null, shape: null, playSafe: false };
// Differs from the defaults in every hint, so a dropped column shows.
const HINTS = { interlaced: false, shape: "4:3", playSafe: true };
const INTERLACED = { ...DEFAULTS, interlaced: true };

/**
 * Boots a server holding two Office episodes and a movie, with one collection
 * of the first episode and the movie and another of the movie alone, and
 * hints saved on a manual clock.
 */
async function startHintServer() {
  const clock = manualClock(FIXTURE_TIME);
  const { server, db } = await startTestServer({
    seed: async (db) => {
      await seedEpisodes(db, [
        ["pilot", 1, 1],
        ["diversity", 1, 2],
      ]);
      await insertTitledItems(db, ["movie"]);
      for (const [id, name, members] of [
        ["mixed", "Mixed", ["pilot", "movie"]],
        ["films", "films", ["movie"]],
      ] as const) {
        await db
          .insertInto("media_collections")
          .values({ ...collectionFixture, id, name })
          .execute();
        await insertMembers(db, id, members, FIXTURE_TIME);
      }
    },
    overrides: (db) => ({
      sourceHints: new SourceHintRepository(db, { now: clock.now }),
    }),
  });
  return { server, db, clock };
}

/** Saves one item's hints. */
function hint(server: FastifyInstance, id: string, hints: object) {
  return send(server, "PUT", `/media-items/${id}/source-hints`, hints);
}

/** Reads every listed item's hints by its ID. */
async function hintsById(server: FastifyInstance) {
  const { body } = await send(server, "GET", "/media-items?limit=200");
  const { items } = body as { items: { id: string; sourceHints: unknown }[] };
  return Object.fromEntries(items.map((item) => [item.id, item.sourceHints]));
}

describe("PUT /media-items/:id/source-hints", () => {
  it("saves hints, then replaces them, answering with the item", async () => {
    const { server, db, clock } = await startHintServer();
    await expect(
      send(server, "GET", "/media-items/movie"),
    ).resolves.toMatchObject({ body: { sourceHints: null } });

    for (const hints of [HINTS, { ...INTERLACED, shape: "16:9" }]) {
      const saved = await hint(server, "movie", hints);
      expect(saved).toMatchObject({
        status: 200,
        body: { id: "movie", sourceHints: hints },
      });
      await expect(send(server, "GET", "/media-items/movie")).resolves.toEqual(
        saved,
      );
      clock.advance(1_000);
    }

    await expect(
      db
        .selectFrom("media_item_source_hints")
        .select(["media_item_id", "created_at", "updated_at"])
        .execute(),
    ).resolves.toEqual([
      {
        media_item_id: "movie",
        created_at: FIXTURE_TIME,
        updated_at: FIXTURE_TIME + 1_000,
      },
    ]);
  });

  it("deletes the row once every hint is at its default", async () => {
    const { server, db } = await startHintServer();
    await hint(server, "movie", HINTS);

    await expect(hint(server, "movie", DEFAULTS)).resolves.toMatchObject({
      status: 200,
      body: { sourceHints: null },
    });

    await expect(
      db.selectFrom("media_item_source_hints").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it.each([
    ["interlaced", "yes"],
    ["shape", "16:10"],
    ["playSafe", null],
    ["playSafe", undefined],
  ])("refuses %s %s and keeps the saved hints", async (field, value) => {
    const { server } = await startHintServer();
    await hint(server, "movie", HINTS);

    await expect(
      hint(server, "movie", { ...DEFAULTS, [field]: value }),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request", fields: [{ path: field }] } },
    });
    await expect(hintsById(server)).resolves.toMatchObject({ movie: HINTS });
  });

  it("refuses an unknown item", async () => {
    const { server } = await startHintServer();

    await expect(hint(server, "missing", HINTS)).resolves.toMatchObject({
      status: 404,
      body: {
        error: { code: "media_item_not_found", mediaItemId: "missing" },
      },
    });
  });
});

describe("GET /media-items/:id/source-hint-targets", () => {
  it("lists an episode's series and each collection it belongs to, with counts", async () => {
    const { server } = await startHintServer();

    await expect(
      send(server, "GET", "/media-items/pilot/source-hint-targets"),
    ).resolves.toEqual({
      status: 200,
      body: {
        series: { tmdbId: OFFICE, name: "The Office", itemCount: 2 },
        collections: [{ id: "mixed", name: "Mixed", itemCount: 2 }],
      },
    });
  });

  it("lists no series for a movie, and its collections by name", async () => {
    const { server } = await startHintServer();

    await expect(
      send(server, "GET", "/media-items/movie/source-hint-targets"),
    ).resolves.toEqual({
      status: 200,
      body: {
        series: null,
        collections: [
          { id: "films", name: "films", itemCount: 1 },
          { id: "mixed", name: "Mixed", itemCount: 2 },
        ],
      },
    });
  });

  it("refuses an unknown item", async () => {
    const { server } = await startHintServer();

    await expect(
      send(server, "GET", "/media-items/missing/source-hint-targets"),
    ).resolves.toMatchObject({
      status: 404,
      body: { error: { code: "media_item_not_found" } },
    });
  });
});

describe("POST /media-items/source-hints/batch", () => {
  it.each([
    [
      { kind: "series", tmdbId: OFFICE },
      { pilot: INTERLACED, diversity: INTERLACED, movie: HINTS },
    ],
    [
      { kind: "collection", mediaCollectionId: "mixed" },
      { pilot: INTERLACED, diversity: null, movie: INTERLACED },
    ],
  ])(
    "replaces the hints of every file in %o and counts them",
    async (target, expected) => {
      const { server } = await startHintServer();
      await hint(server, "pilot", HINTS);
      await hint(server, "movie", HINTS);

      await expect(
        send(server, "POST", BATCH_URL, { hints: INTERLACED, target }),
      ).resolves.toEqual({ status: 200, body: { itemCount: 2 } });

      await expect(hintsById(server)).resolves.toEqual(expected);
    },
  );

  it("clears every file's hints with the defaults", async () => {
    const { server, db } = await startHintServer();
    await hint(server, "pilot", HINTS);

    await expect(
      send(server, "POST", BATCH_URL, {
        hints: DEFAULTS,
        target: { kind: "series", tmdbId: OFFICE },
      }),
    ).resolves.toEqual({ status: 200, body: { itemCount: 2 } });

    await expect(
      db.selectFrom("media_item_source_hints").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it.each([
    [
      { kind: "series", tmdbId: 1 },
      { code: "series_not_found", tmdbId: 1 },
    ],
    [
      { kind: "collection", mediaCollectionId: "missing" },
      { code: "media_collection_not_found", mediaCollectionId: "missing" },
    ],
  ])("refuses the unknown target %o", async (target, error) => {
    const { server } = await startHintServer();

    await expect(
      send(server, "POST", BATCH_URL, { hints: HINTS, target }),
    ).resolves.toMatchObject({ status: 404, body: { error } });
  });

  it.each([
    [{ kind: "root", mediaRootId: rootFixture.id }],
    [{ kind: "series", tmdbId: "2316" }],
  ])("refuses the malformed target %o", async (target) => {
    const { server } = await startHintServer();

    await expect(
      send(server, "POST", BATCH_URL, { hints: HINTS, target }),
    ).resolves.toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
  });
});

describe("source hints in the catalog", () => {
  it("reaches an episode whose TMDB data expired, but not one corrected to another series", async () => {
    const files = [1, 2, 3].map((n) => `Firefly/Season 1/s01e0${n}.mkv`);
    const { server, db } = await scannedWithFirefly(files);
    const [kept, expired, moved] = await Promise.all(
      files.map((file) => idOf(server, file)),
    );
    await correct(server, moved, { seriesName: "Serenity" });
    await db
      .updateTable("metadata_provider_refs")
      .set({ expired_at: FIXTURE_TIME })
      .where("media_item_id", "=", expired)
      .execute();

    await expect(
      send(server, "GET", `/media-items/${kept}/source-hint-targets`),
    ).resolves.toMatchObject({
      body: { series: { name: "Firefly", itemCount: 2 } },
    });
    await expect(
      send(server, "GET", `/media-items/${moved}/source-hint-targets`),
    ).resolves.toMatchObject({ body: { series: null } });
    await expect(
      send(server, "POST", BATCH_URL, {
        hints: HINTS,
        target: { kind: "series", tmdbId: 1437 },
      }),
    ).resolves.toMatchObject({ body: { itemCount: 2 } });
    await expect(hintsById(server)).resolves.toEqual({
      [kept]: HINTS,
      [expired]: HINTS,
      [moved]: null,
    });
  });

  it("keeps hints through a scan", async () => {
    const { server } = await scannedWithFirefly([ALIEN_PATH]);
    const alien = await idOf(server, ALIEN_PATH);
    await hint(server, alien, HINTS);

    await expect(scanThroughRoutes(server)).resolves.toMatchObject({
      phase: "completed",
    });

    await expect(hintsById(server)).resolves.toEqual({ [alien]: HINTS });
  });

  it("drops an item's hints when it is removed, and refuses new ones", async () => {
    const { server, db } = await startHintServer();
    await hint(server, "diversity", HINTS);

    await expect(
      send(server, "POST", "/catalog-removals", {
        target: { mediaItemIds: ["diversity"] },
      }),
    ).resolves.toMatchObject({ status: 200 });

    await expect(hint(server, "diversity", HINTS)).resolves.toMatchObject({
      status: 404,
    });
    await expect(
      db.selectFrom("media_item_source_hints").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it("lists only hinted items under the hinted detail", async () => {
    const { server } = await startHintServer();
    await hint(server, "pilot", INTERLACED);
    await hint(server, "movie", HINTS);
    await hint(server, "movie", DEFAULTS);

    await expect(
      send(server, "GET", "/media-items?detail=hinted"),
    ).resolves.toMatchObject({ body: { total: 1, items: [{ id: "pilot" }] } });
  });
});
