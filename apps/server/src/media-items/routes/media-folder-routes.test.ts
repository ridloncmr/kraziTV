import { afterEach, describe, expect, it } from "vitest";

import { send } from "../../testing/api-requests.js";
import { itemFixtureAt, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const ROOT = rootFixture.path;
const WEEDS = `${ROOT}/TV Shows/Weeds`;

// Boots a server over one root holding a show, a sibling sharing its name's
// start, and a loose file.
async function startServer() {
  const { server } = await startTestServer({
    seed: async (db) => {
      await db.insertInto("media_roots").values(rootFixture).execute();
      await db
        .insertInto("media_items")
        .values([
          itemFixtureAt("pilot", `${WEEDS}/Season 1/pilot.mkv`),
          itemFixtureAt("finale", `${WEEDS}/finale.mkv`),
          itemFixtureAt("other-pilot", `${WEEDS} UK/pilot.mkv`),
          itemFixtureAt("loose", `${ROOT}/loose.mkv`),
        ])
        .execute();
    },
  });
  return server;
}

function folderUrl(path: string, mediaRootId = rootFixture.id, rest = {}) {
  return `/media-items/folder?${new URLSearchParams({ mediaRootId, path, ...rest })}`;
}

describe("GET /media-items/folder", () => {
  it("answers one level with its folders, files, and one total", async () => {
    const server = await startServer();

    expect(await send(server, "GET", folderUrl(WEEDS))).toMatchObject({
      status: 200,
      body: {
        folders: [
          {
            name: "Season 1",
            path: `${WEEDS}/Season 1`,
            itemCount: 1,
            clipType: "show",
          },
        ],
        items: [{ id: "finale", createdAt: expect.stringMatching(/Z$/) }],
        total: 2,
      },
    });
    expect(
      await send(
        server,
        "GET",
        folderUrl(WEEDS, rootFixture.id, { limit: "1", offset: "1" }),
      ),
    ).toMatchObject({
      status: 200,
      body: { folders: [], items: [{ id: "finale" }], total: 2 },
    });
  });

  it.each([
    ["outside the media root", "/media/anime"],
    ["above the media root", `${ROOT}/..`],
    ["that is no absolute path", "TV Shows"],
    ["holding no cataloged file", `${ROOT}/Empty`],
    ["that is really a file", `${ROOT}/loose.mkv`],
  ])("answers not found for a folder %s", async (_label, path) => {
    const server = await startServer();

    expect(await send(server, "GET", folderUrl(path))).toMatchObject({
      status: 404,
      body: { error: { code: "folder_not_found" } },
    });
  });

  it("answers not found for an unknown media root", async () => {
    const server = await startServer();

    expect(await send(server, "GET", folderUrl(ROOT, "nope"))).toMatchObject({
      status: 404,
      body: { error: { code: "media_root_not_found" } },
    });
  });
});

describe("listing inside a folder", () => {
  const folder = { folderRootId: rootFixture.id, folderPath: WEEDS };

  it("searches only files at or below the folder, on every listing route", async () => {
    const server = await startServer();
    const found = { status: 200, body: { items: [{ id: "pilot" }], total: 1 } };
    const params = new URLSearchParams({ ...folder, q: "pilot" });

    expect(await send(server, "GET", `/media-items?${params}`)).toMatchObject(
      found,
    );
    for (const url of ["/media-items/search", "/media-items/matches"]) {
      expect(
        await send(server, "POST", url, { q: "pilot", filter: folder }),
      ).toMatchObject(found);
    }
  });

  it("refuses half a folder instead of listing the whole catalog", async () => {
    const server = await startServer();
    const refused = {
      status: 400,
      body: { error: { code: "invalid_request" } },
    };

    expect(
      await send(server, "GET", `/media-items?folderRootId=${rootFixture.id}`),
    ).toMatchObject(refused);
    expect(
      await send(server, "POST", "/media-items/matches", {
        filter: { folderPath: WEEDS },
      }),
    ).toMatchObject(refused);
  });
});
