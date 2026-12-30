// One mixed library from its first scan to the air, over a real server
// composition: scans, types, suggestions, TMDB, collections, and the schedule
// together. Each part alone has its own suite.
import { join } from "node:path";

import type { ClipType } from "@krazitv/media";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import {
  createChannel,
  send,
  typeFiles,
  windowUrl,
} from "../testing/api-requests.js";
import {
  collectionAssignment,
  itemAssignment,
} from "../testing/assignment-bodies.js";
import { rootFixture } from "../testing/catalog-fixtures.js";
import {
  answerSuggestions,
  listSuggestions,
  namedGroup,
} from "../testing/clip-type-suggestions.js";
import {
  ALIEN_PATH as ALIEN,
  idOf,
  ROOT,
  scanThroughRoutes,
  startEnrichmentServer,
} from "../testing/enrichment-scan.js";
import { SCAN_FIREFLY } from "../testing/scan-metadata.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const EPISODE = "Firefly/Season 1/s01e01.mkv";
const SPECIAL = "Firefly/Season 0/s00e01.mkv";
const GAG_REEL = "Firefly/Extras/gag-reel.mkv";
const COLA = "Commercials/Cola (1984)/cola.mkv";
const SOAP = "Commercials/soap.mkv";

/** A listed file as these tests read it. */
interface Listed {
  id: string;
  path: string;
  clipType: ClipType;
  ownClipType: ClipType | null;
}

/** A file's path below the root, as the tests name it. */
function relative(path: string): string {
  return path.slice(ROOT.length + 1).replaceAll("\\", "/");
}

/** Every cataloged file by its path below the root. */
async function catalog(server: FastifyInstance): Promise<Map<string, Listed>> {
  const { body } = await send(server, "GET", "/media-items?limit=200");
  const { items } = body as { items: Listed[] };
  return new Map(items.map((item) => [relative(item.path), item]));
}

/** Every file's type by its path below the root. */
async function types(server: FastifyInstance) {
  const files = await catalog(server);
  return Object.fromEntries(
    [...files].map(([file, { clipType }]) => [file, clipType]),
  );
}

/** Each suggested file with why and whether it starts ticked. */
async function suggested(server: FastifyInstance) {
  const { groups } = await listSuggestions(server);
  return Object.fromEntries(
    groups.flatMap(({ files, clipType, evidence, startsTicked }) =>
      files.map(({ path }) => [
        relative(path),
        `${clipType}, ${evidence}, ${startsTicked ? "ticked" : "unticked"}`,
      ]),
    ),
  );
}

/** Says what a folder holds; an empty path is the media root. */
async function setFolder(
  server: FastifyInstance,
  folder: string,
  clipType: ClipType,
) {
  const { status } = await send(
    server,
    "PUT",
    "/media-items/folder/clip-type",
    { mediaRootId: rootFixture.id, path: join(ROOT, folder), clipType },
  );
  expect(status).toBe(200);
}

/** The titles TMDB was asked to search for. */
function searches(requests: readonly URL[]) {
  return requests.map((url) => url.searchParams.get("query"));
}

/** Creates a channel that plays one assignment. */
async function channelPlaying(
  server: FastifyInstance,
  number: string,
  assignment: object,
): Promise<string> {
  const created = await createChannel(server, { number, name: number });
  const { id } = created.json<{ id: string }>();
  const { status } = await send(
    server,
    "POST",
    `/channels/${id}/programming-assignments`,
    assignment,
  );
  expect(status).toBe(201);
  return id;
}

/** The files a channel airs over a day, leaving out what is on the air now. */
async function airing(server: FastifyInstance, channelId: string) {
  const now = Date.now();
  const { body } = await send(
    server,
    "GET",
    windowUrl(`/channels/${channelId}/schedule`, now, now + 24 * HOUR),
  );
  const { entries } = body as {
    entries: { mediaItemId: string; startsAt: string }[];
  };
  const pathOf = new Map(
    [...(await catalog(server))].map(([file, { id }]) => [id, file]),
  );
  return new Set(
    entries
      .filter(({ startsAt }) => Date.parse(startsAt) > now)
      .map(({ mediaItemId }) => pathOf.get(mediaItemId)),
  );
}

/** Scans a library of shows, extras, and ads that nobody has typed yet. */
async function scannedMixedLibrary() {
  const files = [EPISODE, SPECIAL, GAG_REEL, ALIEN, COLA, SOAP];
  const durations = new Map(
    [EPISODE, SPECIAL, GAG_REEL, ALIEN].map((file) => [file, 30 * MINUTE]),
  );
  for (const ad of [COLA, SOAP]) durations.set(ad, 2 * MINUTE);
  const context = await startEnrichmentServer({ files, durations });
  context.tmdb.series.push(SCAN_FIREFLY);
  await scanThroughRoutes(context.server);
  return { ...context, files, durations };
}

describe("a mixed library", () => {
  it("is sorted by its suggestions, stays sorted as files come and go, and airs only its shows", async () => {
    const { server, tmdb, files, durations, dependencies } =
      await scannedMixedLibrary();
    expect(searches(tmdb.requests)).toContain("Cola");
    // Nothing is retyped before the owner answers.
    expect(new Set(Object.values(await types(server)))).toEqual(
      new Set(["show"]),
    );
    await expect(suggested(server)).resolves.toEqual({
      [COLA]: "commercial, folder_name, ticked",
      [SOAP]: "commercial, folder_name, ticked",
      [GAG_REEL]: "filler, extra, ticked",
      [SPECIAL]: "filler, season_zero, unticked",
    });
    // The whole library plays from one collection of its root folder.
    const { body } = await send(server, "POST", "/media-collections", {
      name: "Everything",
      criterion: { kind: "folder", mediaRootId: rootFixture.id, path: ROOT },
    });
    const collectionId = (body as { id: string }).id;
    const channel = await channelPlaying(
      server,
      "5",
      collectionAssignment(collectionId),
    );
    await expect(airing(server, channel)).resolves.toContain(SOAP);

    await answerSuggestions(
      server,
      "accept",
      namedGroup(join(ROOT, "Commercials")),
      namedGroup(join(ROOT, "Firefly", "Extras"), { evidence: "extra" }),
    );
    await answerSuggestions(
      server,
      "decline",
      namedGroup(join(ROOT, "Firefly", "Season 0"), {
        evidence: "season_zero",
        startsTicked: false,
      }),
    );

    await expect(airing(server, channel)).resolves.toEqual(
      new Set([ALIEN, EPISODE, SPECIAL]),
    );

    // An ad and an episode come, one ad moves among the films, one goes.
    const added = "Commercials/Tea (1990)/tea.mkv";
    const moved = "Films/cola.mkv";
    const secondEpisode = "Firefly/Season 1/s01e02.mkv";
    files.splice(files.indexOf(COLA), 1, moved);
    files.splice(files.indexOf(SOAP), 1, added, secondEpisode);
    durations.set(added, 2 * MINUTE).set(moved, 2 * MINUTE);
    durations.set(secondEpisode, 30 * MINUTE);
    tmdb.requests.length = 0;
    await scanThroughRoutes(server);
    await dependencies.collectionMaintenance.request();

    await expect(types(server)).resolves.toEqual({
      [ALIEN]: "show",
      [EPISODE]: "show",
      [secondEpisode]: "show",
      [SPECIAL]: "show",
      [GAG_REEL]: "filler",
      [COLA]: "commercial",
      [SOAP]: "commercial",
      [added]: "commercial",
      [moved]: "show",
    });
    // The declined special stays quiet; the moved ad is a new file.
    await expect(suggested(server)).resolves.toEqual({
      [moved]: "commercial, short, ticked",
    });
    expect(searches(tmdb.requests)).not.toContain("Tea");
    // Missing files still count in a folder: nothing here reads the disk.
    await expect(
      send(
        server,
        "GET",
        `/media-items/folder?mediaRootId=${rootFixture.id}&path=${encodeURIComponent(ROOT)}`,
      ),
    ).resolves.toMatchObject({
      body: {
        folders: expect.arrayContaining([
          expect.objectContaining({
            name: "Commercials",
            itemCount: 3,
            clipType: "commercial",
          }),
        ]),
      },
    });
    await expect(airing(server, channel)).resolves.toEqual(
      new Set([ALIEN, EPISODE, secondEpisode, SPECIAL, moved]),
    );

    await send(server, "POST", `/media-collections/${collectionId}/conversion`);
    const aired = await airing(server, channel);
    expect(aired).toContain(added);
    expect(aired).toContain(GAG_REEL);
  });

  it("follows the closest type through a rescan, and a clip chosen by itself airs", async () => {
    const { server, files } = await scannedMixedLibrary();
    await setFolder(server, "", "promo");
    await setFolder(server, "Commercials", "commercial");
    await typeFiles(server, [await idOf(server, SOAP)], "bumper");
    const channel = await channelPlaying(
      server,
      "6",
      itemAssignment(await idOf(server, COLA)),
    );
    const sorted = {
      [ALIEN]: "promo",
      [EPISODE]: "promo",
      [SPECIAL]: "promo",
      [GAG_REEL]: "promo",
      [COLA]: "commercial",
      [SOAP]: "bumper",
    };
    await expect(types(server)).resolves.toEqual(sorted);

    await scanThroughRoutes(server);

    await expect(types(server)).resolves.toEqual(sorted);
    await expect(suggested(server)).resolves.toEqual({});
    await expect(airing(server, channel)).resolves.toEqual(new Set([COLA]));

    // A file's own type goes with its path, so a renamed file follows its folder.
    const renamed = "Ads/soap.mkv";
    files.splice(files.indexOf(SOAP), 1, renamed);
    await scanThroughRoutes(server);
    expect((await catalog(server)).get(renamed)).toMatchObject({
      clipType: "promo",
      ownClipType: null,
    });
  });
});
