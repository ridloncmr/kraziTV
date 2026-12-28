import type { FastifyInstance } from "fastify";
import { afterEach, expect, it } from "vitest";

import { send, waitForMembers } from "../../testing/api-requests.js";
import {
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
const ADS = `${ROOT}/Clips/Ads`;

// Boots a server over a root holding two ads at different levels, and a
// folder whose only file was removed.
async function startServer() {
  const { server } = await startTestServer({
    seed: async (db) => {
      await db.insertInto("media_roots").values(rootFixture).execute();
      await db
        .insertInto("media_items")
        .values([
          itemFixtureAt("soap", `${ADS}/soap.mkv`),
          itemFixtureAt("cereal", `${ADS}/1980s/cereal.mkv`),
          itemFixtureAt("promo", `${ROOT}/Clips/Ads Old/promo.mkv`),
          itemFixtureAt("gone", `${ROOT}/Removed/gone.mkv`, {
            removed_at: FIXTURE_TIME,
          }),
        ])
        .execute();
    },
  });
  return server;
}

// Asks for a collection of the folder at `path`.
function create(
  server: FastifyInstance,
  path: string,
  { name = "Ads", mediaRootId = rootFixture.id } = {},
) {
  return send(server, "POST", "/media-collections", {
    name,
    criterion: { kind: "folder", mediaRootId, path },
  });
}

it("creates a collection of every file below a folder, labelled by its path in the root", async () => {
  const server = await startServer();

  const created = await create(server, `${ADS}/`);

  expect(created).toMatchObject({
    status: 201,
    body: {
      name: "Ads",
      maintenanceMode: "automatic",
      criterion: { kind: "folder", path: ADS },
      criterionLabel: "Clips/Ads",
      maintenanceIncomplete: false,
    },
  });
  await waitForMembers(
    server,
    created.body.id as string,
    ["cereal", "soap"],
    0,
  );
});

it("labels a collection of a whole media root by its full path", async () => {
  const server = await startServer();

  expect((await create(server, ROOT)).body).toMatchObject({
    criterionLabel: ROOT,
  });
});

it("returns the first collection when the same folder is asked for twice", async () => {
  const server = await startServer();
  const first = await create(server, ADS);

  const second = await create(server, `${ADS}/`, { name: "More ads" });

  expect(second).toEqual({ status: 200, body: first.body });
  expect((await send(server, "GET", "/media-collections")).body).toHaveLength(
    1,
  );
});

it.each([
  ["holding no cataloged file", `${ROOT}/Clips/Empty`],
  ["whose only file was removed", `${ROOT}/Removed`],
  ["outside the media root", "/elsewhere/Ads"],
  ["that is not absolute", "Clips/Ads"],
])("refuses a folder %s", async (_label, path) => {
  const server = await startServer();

  expect(await create(server, path)).toMatchObject({
    status: 404,
    body: { error: { code: "folder_not_found" } },
  });
  expect((await send(server, "GET", "/media-collections")).body).toEqual([]);
});

it("refuses an unknown media root", async () => {
  const server = await startServer();

  expect(await create(server, ADS, { mediaRootId: "nope" })).toMatchObject({
    status: 404,
    body: { error: { code: "media_root_not_found" } },
  });
});

it("refuses a folder named without its media root, and changing a criterion to a folder", async () => {
  const server = await startServer();
  const { body } = await create(server, ADS);
  const criterion = { kind: "folder", path: ADS };

  for (const [method, url, payload] of [
    ["POST", "/media-collections", { name: "Ads", criterion }],
    ["PATCH", `/media-collections/${body.id as string}`, { criterion }],
  ] as const) {
    expect(await send(server, method, url, payload)).toMatchObject({
      status: 400,
      body: { error: { code: "invalid_request" } },
    });
  }
});
