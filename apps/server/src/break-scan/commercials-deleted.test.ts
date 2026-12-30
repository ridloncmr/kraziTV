import type { FastifyInstance } from "fastify";
import { afterEach, expect, it, vi } from "vitest";

import { send } from "../testing/api-requests.js";
import { idOf, STAMP } from "../testing/break-scan-channel-setup.js";
import { FOUND, MINUTE } from "../testing/break-scan-setup.js";
import { collectionMember, itemMember } from "../testing/bucket-fixtures.js";
import { putBucket } from "../testing/bucket-requests.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import {
  insertCollectionOfItems,
  seedScheduleScenario,
} from "../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

it.each([
  {
    what: "file",
    commercial: itemMember("ads-1"),
    remove: (server: FastifyInstance) =>
      send(server, "POST", "/catalog-removals", {
        target: { mediaItemIds: ["ads-1"] },
      }),
  },
  {
    what: "collection",
    commercial: collectionMember("ads"),
    remove: (server: FastifyInstance) =>
      send(server, "DELETE", "/media-collections/ads"),
  },
])(
  "checks no more of a channel's shows once its last commercial, a $what, is deleted",
  async ({ commercial, remove }) => {
    const { server, breakDetector } = await startTestServer({
      seed: async (db) => {
        await seedScheduleScenario(db, {
          items: [22, 23, 24].map((minutes) => ({
            durationMs: minutes * MINUTE,
          })),
          source: "chronological",
        });
        await insertCollectionOfItems(db, "ads", [30_000]);
        await db.updateTable("media_items").set(STAMP).execute();
      },
    });
    breakDetector.loudnessLufs = -20;
    await server.ready();
    const checked = () => breakDetector.started.map(({ path }) => idOf(path));
    await putBucket(
      server,
      `/channels/${channelFixture.id}/buckets/commercial`,
      [commercial],
    );
    await vi.waitFor(() => expect(checked()).toEqual(["item-002"]));

    const { status } = await remove(server);
    expect(status).toBeLessThan(300);
    breakDetector.started[0]?.resolve(FOUND);

    // The check under way ends well, and its place goes to no other show.
    await vi.waitFor(async () =>
      expect((await send(server, "GET", "/break-scan")).body).toMatchObject({
        state: "caught_up",
        counts: { checked: 1 },
      }),
    );
    expect(checked()).toEqual(["item-002"]);
  },
);
