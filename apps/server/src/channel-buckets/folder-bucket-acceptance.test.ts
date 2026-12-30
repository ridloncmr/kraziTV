// Breaks and branding spec 0003 acceptance: a folder of ads in a bucket, from
// the three requests the Breaks tab sends through what later scans change,
// over HTTP on the real composition.
import { join } from "node:path";

import type { FastifyInstance } from "fastify";
import { afterEach, expect, it } from "vitest";

import {
  createChannel,
  send,
  waitForMembers,
  waitForScan,
} from "../testing/api-requests.js";
import { putBucket } from "../testing/bucket-requests.js";
import { rootFixture } from "../testing/catalog-fixtures.js";
import {
  idOf,
  ROOT,
  scanThroughRoutes,
  startEnrichmentServer,
} from "../testing/enrichment-scan.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const COLA = "Ads/Cola (1984)/cola.mkv";
const SOAP = "Ads/soap.mkv";
const FOLDER = join(ROOT, "Ads");

/** How many ads a channel's Commercials can air now. */
async function adCount(server: FastifyInstance, channelId: string) {
  const { body } = await send(server, "GET", `/channels/${channelId}/buckets`);
  const buckets = body as { bucket: string; clipCount: number }[];
  return buckets.find(({ bucket }) => bucket === "commercial")?.clipCount;
}

/** Every cataloged file's type. */
async function types(server: FastifyInstance) {
  const { body } = await send(server, "GET", "/media-items?limit=200");
  return (body as { items: { clipType: string }[] }).items.map(
    ({ clipType }) => clipType,
  );
}

it("marks a folder of ads, follows its scans on every channel, and fills again once its media root is back", async () => {
  const files = [COLA];
  const { server, tmdb } = await startEnrichmentServer({
    files,
    durations: new Map([
      [COLA, 30_000],
      [SOAP, 15_000],
    ]),
  });
  await scanThroughRoutes(server);
  // Until the folder is marked, its files are looked up as films.
  expect(tmdb.requests).not.toEqual([]);

  const marked = await send(server, "PUT", "/media-items/folder/clip-type", {
    mediaRootId: rootFixture.id,
    path: FOLDER,
    clipType: "commercial",
  });
  expect(marked.status).toBe(200);
  const made = await send(server, "POST", "/media-collections", {
    name: "Ads",
    criterion: { kind: "folder", mediaRootId: rootFixture.id, path: FOLDER },
  });
  const ads = (made.body as { id: string }).id;
  const channels: string[] = [];
  for (const number of ["5", "6"]) {
    const created = await createChannel(server, { number, name: number });
    const { id } = created.json<{ id: string }>();
    channels.push(id);
    const { status } = await putBucket(
      server,
      `/channels/${id}/buckets/commercial`,
      [{ source: { kind: "collection", mediaCollectionId: ads }, hours: null }],
    );
    expect(status).toBe(200);
  }
  const counts = () => Promise.all(channels.map((id) => adCount(server, id)));
  await expect(counts()).resolves.toEqual([1, 1]);

  tmdb.requests.length = 0;
  files.push(SOAP);
  await scanThroughRoutes(server);
  await waitForMembers(server, ads, [
    await idOf(server, COLA),
    await idOf(server, SOAP),
  ]);

  await expect(counts()).resolves.toEqual([2, 2]);
  await expect(types(server)).resolves.toEqual(["commercial", "commercial"]);
  expect(tmdb.requests).toEqual([]);

  const removal = await send(server, "POST", "/catalog-removals", {
    target: { mediaRootId: rootFixture.id },
  });
  expect(removal.status).toBe(200);
  await waitForMembers(server, ads, []);
  await expect(counts()).resolves.toEqual([0, 0]);

  const added = await send(server, "POST", "/media-roots", { path: ROOT });
  const rootId = (added.body as { id: string }).id;
  await send(server, "POST", `/media-roots/${rootId}/scan`);
  await waitForScan(server, rootId);
  await waitForMembers(server, ads, [
    await idOf(server, COLA),
    await idOf(server, SOAP),
  ]);

  await expect(counts()).resolves.toEqual([2, 2]);
  // The folder's type left with its root, yet the bucket still airs the files.
  await expect(types(server)).resolves.toEqual(["show", "show"]);
});
