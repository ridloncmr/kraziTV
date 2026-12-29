import { afterEach, describe, expect, it } from "vitest";

import { insertMembers } from "../../media-collections/persistence/collection-rows.js";
import { send } from "../../testing/api-requests.js";
import { collectionAssignment } from "../../testing/assignment-bodies.js";
import {
  animeRootFixture,
  collectionFixture,
  FIXTURE_TIME,
  itemFixtureAt,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const ROOT = rootFixture.path;
const FOLDER_URL = "/media-items/folder/clip-type";
const BATCH_URL = "/media-items/clip-types/batch";

/**
 * Boots a server over one root holding an ad, a promo below it, and a movie,
 * with a collection of the ad and the movie, and a second root holding nothing.
 */
async function startServer() {
  const { server, db } = await startTestServer({
    seed: async (db) => {
      await db
        .insertInto("media_roots")
        .values([rootFixture, animeRootFixture])
        .execute();
      await db
        .insertInto("media_items")
        .values([
          itemFixtureAt("cola", `${ROOT}/Ads/cola.mp4`),
          itemFixtureAt("tease", `${ROOT}/Ads/Promos/tease.mp4`),
          itemFixtureAt("alien", `${ROOT}/alien.mkv`),
        ])
        .execute();
      await db
        .insertInto("media_collections")
        .values(collectionFixture)
        .execute();
      await insertMembers(
        db,
        collectionFixture.id,
        ["cola", "alien"],
        FIXTURE_TIME,
      );
    },
  });
  return { server, db };
}

/** A folder write's body, for the ads unless told otherwise. */
function folderBody(overrides: object = {}) {
  return {
    mediaRootId: rootFixture.id,
    path: `${ROOT}/Ads`,
    clipType: "commercial",
    ...overrides,
  };
}

describe("PUT /media-items/folder/clip-type", () => {
  it("types the folder's files, and shows it on files, folders, and roots", async () => {
    const { server } = await startServer();

    expect(await send(server, "PUT", FOLDER_URL, folderBody())).toEqual({
      status: 200,
      body: { changedItemCount: 2 },
    });

    expect(await send(server, "GET", "/media-items/cola")).toMatchObject({
      body: { clipType: "commercial", ownClipType: null },
    });
    expect(await send(server, "GET", "/media-items/alien")).toMatchObject({
      body: { clipType: "show", ownClipType: null },
    });
    const level = (path: string) =>
      send(
        server,
        "GET",
        `/media-items/folder?${new URLSearchParams({ mediaRootId: rootFixture.id, path })}`,
      );
    expect(await level(ROOT)).toMatchObject({
      body: {
        folders: [{ name: "Ads", clipType: "commercial" }],
        items: [{ id: "alien", clipType: "show" }],
      },
    });
    expect(await level(`${ROOT}/Ads`)).toMatchObject({
      body: { folders: [{ name: "Promos", clipType: "commercial" }] },
    });
  });

  it("types a media root before its first scan, and lists each root's type", async () => {
    const { server } = await startServer();

    expect(
      await send(
        server,
        "PUT",
        FOLDER_URL,
        folderBody({
          mediaRootId: animeRootFixture.id,
          path: animeRootFixture.path,
          clipType: "infomercial",
        }),
      ),
    ).toEqual({ status: 200, body: { changedItemCount: 0 } });

    expect(await send(server, "GET", "/media-roots")).toMatchObject({
      body: [
        { id: animeRootFixture.id, clipType: "infomercial" },
        { id: rootFixture.id, clipType: "show" },
      ],
    });
  });

  it.each([
    ["an unknown root", { mediaRootId: "nope" }, "media_root_not_found"],
    ["an empty folder", { path: `${ROOT}/Empty` }, "folder_not_found"],
    ["a folder outside", { path: "/media/anime" }, "folder_not_found"],
    ["a file", { path: `${ROOT}/alien.mkv` }, "folder_not_found"],
  ])("answers not found for %s", async (_label, overrides, code) => {
    const { server } = await startServer();

    expect(
      await send(server, "PUT", FOLDER_URL, folderBody(overrides)),
    ).toMatchObject({ status: 404, body: { error: { code } } });
  });

  it.each(["advert", null, undefined])(
    "refuses the folder type %s",
    async (clipType) => {
      const { server } = await startServer();

      expect(
        await send(server, "PUT", FOLDER_URL, folderBody({ clipType })),
      ).toMatchObject({
        status: 400,
        body: {
          error: { code: "invalid_request", fields: [{ path: "clipType" }] },
        },
      });
    },
  );
});

describe("POST /media-items/clip-types/batch", () => {
  it("sets files' own type, then returns them to their folder's", async () => {
    const { server } = await startServer();
    const mediaItemIds = ["cola", "alien"];

    expect(
      await send(server, "POST", BATCH_URL, {
        mediaItemIds,
        clipType: "station_id",
      }),
    ).toEqual({ status: 200, body: { changedItemCount: 2 } });
    expect(await send(server, "GET", "/media-items/alien")).toMatchObject({
      body: { clipType: "station_id", ownClipType: "station_id" },
    });
    await send(server, "PUT", FOLDER_URL, folderBody());

    expect(
      await send(server, "POST", BATCH_URL, { mediaItemIds, clipType: null }),
    ).toEqual({ status: 200, body: { changedItemCount: 2 } });
    expect(await send(server, "GET", "/media-items/cola")).toMatchObject({
      body: { clipType: "commercial", ownClipType: null },
    });
  });

  it("names every unknown file and changes none", async () => {
    const { server } = await startServer();

    expect(
      await send(server, "POST", BATCH_URL, {
        mediaItemIds: ["alien", "nope"],
        clipType: "promo",
      }),
    ).toMatchObject({
      status: 400,
      body: {
        error: {
          code: "media_item_not_found",
          mediaItemIds: ["nope"],
        },
      },
    });
    expect(await send(server, "GET", "/media-items/alien")).toMatchObject({
      body: { clipType: "show" },
    });
  });

  it.each([
    ["an unknown type", { mediaItemIds: ["alien"], clipType: "advert" }],
    ["no type", { mediaItemIds: ["alien"] }],
    ["no file", { mediaItemIds: [], clipType: "promo" }],
    ["a repeated file", { mediaItemIds: ["cola", "cola"], clipType: null }],
  ])("refuses %s", async (_label, body) => {
    const { server } = await startServer();

    expect(await send(server, "POST", BATCH_URL, body)).toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
  });
});

it("leaves collections and assignments holding a file whose type changes", async () => {
  const { server, db } = await startServer();
  const created = await send(server, "POST", "/channels", {
    number: "5",
    name: "Movies",
  });
  const { id: channelId } = created.body as { id: string };
  const assigned = await send(
    server,
    "POST",
    `/channels/${channelId}/programming-assignments`,
    {
      ...collectionAssignment(collectionFixture.id),
      members: [
        { kind: "media_item", mediaItemId: "alien" },
        { kind: "collection", mediaCollectionId: collectionFixture.id },
      ],
    },
  );
  expect(assigned.status).toBe(201);
  const members = () =>
    Promise.all([
      db.selectFrom("media_collection_items").selectAll().execute(),
      db.selectFrom("programming_assignment_members").selectAll().execute(),
    ]);
  const before = await members();
  expect(before.map((rows) => rows.length)).toEqual([2, 2]);

  await send(server, "PUT", FOLDER_URL, folderBody());
  await send(server, "POST", BATCH_URL, {
    mediaItemIds: ["alien"],
    clipType: "filler",
  });

  await expect(members()).resolves.toEqual(before);
});
