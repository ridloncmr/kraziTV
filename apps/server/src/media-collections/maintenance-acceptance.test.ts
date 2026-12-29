import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import {
  send,
  typeFiles,
  waitForMembers,
  waitForScan,
} from "../testing/api-requests.js";
import { rootFixture } from "../testing/catalog-fixtures.js";
import {
  correct,
  idOf,
  ROOT,
  scanThroughRoutes as scan,
  startEnrichmentServer,
} from "../testing/enrichment-scan.js";
import { SCAN_FIREFLY } from "../testing/scan-metadata.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import {
  ACCEPTED,
  EPISODE,
  apply,
  SOME_SHOW,
  TRACKS,
  scanned as scannedDiscRip,
} from "../testing/track-mapping-fixtures.js";

afterEach(cleanUpTestEnvironment);

const E1 = "Firefly/Season 1/s01e01.mkv";
const E2 = "Firefly/Season 1/s01e02.mkv";
const E3 = "Firefly/Season 1/s01e03.mkv";

// Creates a collection and returns its ID.
async function create(server: FastifyInstance, body: object): Promise<string> {
  const { status, body: created } = await send(
    server,
    "POST",
    "/media-collections",
    body,
  );
  expect(status).toBe(201);
  return (created as { id: string }).id;
}

/**
 * Scans two Firefly episodes, then creates an automatic Firefly collection
 * and a manual snapshot of the same episodes. Writers in each test ask the
 * server's real maintenance for passes; tests only wait for the result.
 */
async function fireflyCollections() {
  const files = [E2, E1];
  const context = await startEnrichmentServer({ files });
  context.tmdb.series.push(SCAN_FIREFLY);
  await scan(context.server);
  const { server } = context;
  const e1 = await idOf(server, E1);
  const e2 = await idOf(server, E2);
  const automatic = await create(server, {
    name: "Firefly",
    criterion: { kind: "series", tmdbId: SCAN_FIREFLY.id },
  });
  const snapshot = await create(server, {
    name: "Firefly snapshot",
    mediaItemIds: [e1, e2],
  });
  return { ...context, files, e1, e2, automatic, snapshot };
}

describe("automatic collection maintenance", () => {
  it("adds a newly scanned episode to the automatic collection but not to a manual snapshot", async () => {
    const { server, files, e1, e2, automatic, snapshot } =
      await fireflyCollections();

    files.push(E3);
    await scan(server);
    const e3 = await idOf(server, E3);

    await waitForMembers(server, automatic, [e1, e2, e3]);
    await waitForMembers(server, snapshot, [e1, e2], 0);
  });

  it("keeps members retyped as clips, through a later scan too", async () => {
    const { server, dependencies, e1, e2, automatic, snapshot } =
      await fireflyCollections();

    await typeFiles(server, [e1, e2], "filler");
    await scan(server);
    await dependencies.collectionMaintenance.request();

    await waitForMembers(server, automatic, [e1, e2], 0);
    await waitForMembers(server, snapshot, [e1, e2], 0);
  });

  it("reorders after a season correction and drops a rejected episode", async () => {
    const { server, e1, e2, automatic, snapshot } = await fireflyCollections();

    expect((await correct(server, e1, { seasonNumber: 2 })).status).toBe(200);
    await waitForMembers(server, automatic, [e2, e1]);

    expect(
      (await send(server, "POST", `/metadata/matches/${e2}/rejection`)).status,
    ).toBe(200);
    await waitForMembers(server, automatic, [e1]);
    await waitForMembers(server, snapshot, [e1, e2], 0);
  });

  it("adds disc tracks once they are mapped to the series' episodes", async () => {
    const { server } = await scannedDiscRip();
    const someShow = await create(server, {
      name: "Some Show",
      criterion: { kind: "series", tmdbId: SOME_SHOW.id },
    });
    // The ordinary episode file is matched to the series by its folder,
    // although TMDB lists only four episodes; the tracks wait for mapping.
    const episode = await idOf(server, EPISODE);
    await waitForMembers(server, someShow, [episode], 0);

    expect((await apply(server, ACCEPTED)).status).toBe(200);

    await waitForMembers(server, someShow, [
      await idOf(server, TRACKS.first),
      await idOf(server, TRACKS.second),
      await idOf(server, TRACKS.third),
      episode,
    ]);
  });

  it("adds a newly matched franchise movie at its release position", async () => {
    const { server, files, franchise } = await indianaJones([RAIDERS, CRUSADE]);
    const raiders = await idOf(server, RAIDERS);
    const crusade = await idOf(server, CRUSADE);
    await waitForMembers(server, franchise, [raiders, crusade], 0);

    files.push(DOOM);
    await scan(server);

    await waitForMembers(server, franchise, [
      raiders,
      await idOf(server, DOOM),
      crusade,
    ]);
  });

  it("keeps excluded movies out across a rescan and a correction while a new one still joins", async () => {
    const { server, files, franchise } = await indianaJones([
      RAIDERS,
      DOOM,
      CRUSADE,
    ]);
    const raiders = await idOf(server, RAIDERS);
    for (const file of [DOOM, CRUSADE]) {
      const excluded = await send(
        server,
        "PUT",
        `/media-collections/${franchise}/exclusions/${await idOf(server, file)}`,
      );
      expect(excluded.status).toBe(204);
    }
    await waitForMembers(server, franchise, [raiders], 0);

    expect(
      (await correct(server, await idOf(server, CRUSADE), { title: "Crusade" }))
        .status,
    ).toBe(200);
    files.push(SKULL);
    await scan(server);

    await waitForMembers(server, franchise, [
      raiders,
      await idOf(server, SKULL),
    ]);
  });
});

const RAIDERS = "Raiders of the Lost Ark (1981)/movie.mkv";
const DOOM = "Indiana Jones and the Temple of Doom (1984)/movie.mkv";
const CRUSADE = "Indiana Jones and the Last Crusade (1989)/movie.mkv";
const SKULL =
  "Indiana Jones and the Kingdom of the Crystal Skull (2008)/movie.mkv";

/**
 * Scans `files` with every Indiana Jones movie known to TMDB, then creates
 * an automatic collection of the franchise. Push to `files` to scan more.
 */
async function indianaJones(initial: string[]) {
  const indy = { id: 84, name: "Indiana Jones Collection" };
  const files = [...initial];
  const { server, tmdb } = await startEnrichmentServer({ files });
  tmdb.movies.push(
    {
      id: 85,
      title: "Raiders of the Lost Ark",
      releaseDate: "1981-06-12",
      franchise: indy,
    },
    {
      id: 87,
      title: "Indiana Jones and the Temple of Doom",
      releaseDate: "1984-05-23",
      franchise: indy,
    },
    {
      id: 89,
      title: "Indiana Jones and the Last Crusade",
      releaseDate: "1989-05-24",
      franchise: indy,
    },
    {
      id: 217,
      title: "Indiana Jones and the Kingdom of the Crystal Skull",
      releaseDate: "2008-05-21",
      franchise: indy,
    },
  );
  await scan(server);
  const franchise = await create(server, {
    name: "Indiana Jones",
    criterion: { kind: "franchise", tmdbId: indy.id },
  });
  return { server, files, franchise };
}

describe("folder collection maintenance", () => {
  const SOAP = "Clips/Ads/soap.mkv";
  const CEREAL = "Clips/Ads/1980s/cereal.mkv";
  const FOLDER = join(ROOT, "Clips", "Ads");

  // Scans one ad and collects its folder; tests change `files` and rescan.
  async function adsCollection() {
    const files = [SOAP];
    const context = await startEnrichmentServer({ files });
    const { server } = context;
    await scan(server);
    const ads = await create(server, {
      name: "Ads",
      criterion: {
        kind: "folder",
        mediaRootId: rootFixture.id,
        path: FOLDER,
      },
    });
    return { ...context, files, ads };
  }

  it("adds a file scanned into the folder and drops one the owner removes", async () => {
    const { server, files, ads } = await adsCollection();
    const soap = await idOf(server, SOAP);

    files.push(CEREAL);
    await scan(server);
    const cereal = await idOf(server, CEREAL);
    await waitForMembers(server, ads, [cereal, soap]);

    const removal = await send(server, "POST", "/catalog-removals", {
      target: { mediaItemIds: [soap] },
    });
    expect(removal.status).toBe(200);
    await waitForMembers(server, ads, [cereal]);
  });

  it("empties when its media root is removed and fills again once the root is added back and scanned", async () => {
    const { server, db, ads } = await adsCollection();
    const label = async () =>
      (await send(server, "GET", `/media-collections/${ads}`)).body
        .criterionLabel as string;
    expect(await label()).toBe(join("Clips", "Ads"));

    const removal = await send(server, "POST", "/catalog-removals", {
      target: { mediaRootId: rootFixture.id },
    });
    expect(removal.status).toBe(200);
    await waitForMembers(server, ads, []);
    expect(await label()).toBe(FOLDER);

    const added = await send(server, "POST", "/media-roots", { path: ROOT });
    expect(added.status).toBe(201);
    const rootId = added.body.id as string;
    expect(rootId).not.toBe(rootFixture.id);
    // The purge left nothing of the first root for the scan to restore.
    expect(await db.selectFrom("media_items").select("id").execute()).toEqual(
      [],
    );
    await send(server, "POST", `/media-roots/${rootId}/scan`);
    await waitForScan(server, rootId);

    await waitForMembers(server, ads, [await idOf(server, SOAP)]);
    expect(await label()).toBe(join("Clips", "Ads"));
  });
});
