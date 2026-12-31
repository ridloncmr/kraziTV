import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  send,
  typeFolder,
  waitForMembers,
  waitForScan,
} from "../testing/api-requests.js";
import { collectionAssignment } from "../testing/assignment-bodies.js";
import { FOUND, MINUTE } from "../testing/break-scan-setup.js";
import { idOf, STAMP } from "../testing/break-scan-channel-setup.js";
import { collectionMember, itemMember } from "../testing/bucket-fixtures.js";
import { putBucket } from "../testing/bucket-requests.js";
import { insertTitledItems, rootFixture } from "../testing/catalog-fixtures.js";
import {
  assignmentFixture,
  assignmentMemberFixture,
  channelFixture,
} from "../testing/channel-fixtures.js";
import { PROBE_RESULT } from "../testing/discovery-fixtures.js";
import {
  idOf as itemIdOf,
  ROOT,
  scanThroughRoutes,
  startEnrichmentServer,
} from "../testing/enrichment-scan.js";
import {
  insertCollectionOfItems,
  seedScheduleScenario,
} from "../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const BUCKETS = `/channels/${channelFixture.id}/buckets`;
const COMMERCIALS = `${BUCKETS}/commercial`;
const ADS = [collectionMember("ads")];
const ANSWER = { hasStartedUnasked: false, uncheckedShows: { count: 3 } };

/**
 * Starts the real server with a channel airing three shows in order, a second
 * one airing "other", and a collection of ads that no bucket holds yet.
 */
async function setUp() {
  const { server, dependencies, breakDetector } = await startTestServer({
    seed: async (db) => {
      await seedScheduleScenario(db, {
        items: [22, 23, 24].map((minutes) => ({
          durationMs: minutes * MINUTE,
        })),
        source: "chronological",
      });
      await insertCollectionOfItems(db, "ads", [30_000]);
      await insertTitledItems(db, ["other"]);
      await db.updateTable("media_items").set(STAMP).execute();
      await db
        .insertInto("channels")
        .values({ ...channelFixture, id: "second", number: "70" })
        .execute();
      await db
        .insertInto("programming_source_assignments")
        .values({ ...assignmentFixture, id: "others", channel_id: "second" })
        .execute();
      await db
        .insertInto("programming_assignment_members")
        .values({
          ...assignmentMemberFixture,
          assignment_id: "others",
          channel_id: "second",
          source_kind: "media_item",
          media_collection_id: null,
          media_item_id: "other",
        })
        .execute();
    },
  });
  breakDetector.loudnessLufs = -20;
  await server.ready();
  const status = async () => (await send(server, "GET", "/break-scan")).body;
  const checked = () => breakDetector.started.map(({ path }) => idOf(path));
  return { server, dependencies, breakDetector, status, checked };
}

describe("a file added to a show on a channel with commercials", () => {
  it.each(["scan", "new_files"])(
    "is checked after the next media scan (kind: %s), with nothing else done and no other file decoded again",
    async (kind) => {
      const files = ["Shows/e1.mkv", "Shows/e2.mkv", "Ads/cola.mkv"];
      const { server, breakDetector } = await startEnrichmentServer({
        files,
        durations: new Map(
          [1, 2, 3].map((episode) => [`Shows/e${episode}.mkv`, 22 * MINUTE]),
        ),
      });
      breakDetector.loudnessLufs = -20;
      const { fileSize, fileModifiedAt } = PROBE_RESULT;
      breakDetector.stamp = { fileSize, fileModifiedAt };
      const checked = () => breakDetector.started.map(({ path }) => path);
      /** Lets the nth check finish, and waits until nothing is left to check. */
      const finish = async (count: number) => {
        await vi.waitFor(() => expect(checked()).toHaveLength(count));
        breakDetector.started[count - 1]?.resolve(FOUND);
        await vi.waitFor(async () =>
          expect((await send(server, "GET", "/break-scan")).body).toMatchObject(
            { counts: { checked: count } },
          ),
        );
      };
      await scanThroughRoutes(server);
      await typeFolder(server, "Ads", "commercial");
      const create = async (url: string, body: object) => {
        const created = await send(server, "POST", url, body);
        expect(created.status).toBe(201);
        return (created.body as { id: string }).id;
      };
      const show = await create("/media-collections", {
        name: "Show",
        criterion: {
          kind: "folder",
          mediaRootId: rootFixture.id,
          path: join(ROOT, "Shows"),
        },
      });
      const [e1, e2] = [
        await itemIdOf(server, "Shows/e1.mkv"),
        await itemIdOf(server, "Shows/e2.mkv"),
      ];
      await waitForMembers(server, show, [e1, e2]);
      const channel = await create("/channels", { number: "5", name: "Five" });
      await create(
        `/channels/${channel}/programming-assignments`,
        collectionAssignment(show),
      );
      await putBucket(server, `/channels/${channel}/buckets/commercial`, [
        itemMember(await itemIdOf(server, "Ads/cola.mkv")),
      ]);
      await finish(1);
      await finish(2);

      files.push("Shows/e3.mkv");
      await send(server, "POST", `/media-roots/${rootFixture.id}/scan`, {
        kind,
      });
      await expect(waitForScan(server, rootFixture.id)).resolves.toMatchObject({
        phase: "completed",
        summary: { breakCheckCount: 1 },
      });
      await finish(3);

      expect(checked().at(-1)).toBe(join(ROOT, "Shows/e3.mkv"));
      expect(new Set(checked()).size).toBe(3);
      expect(breakDetector.measured).toHaveLength(1);
    },
  );
});

describe("a channel's commercials", () => {
  it("start the check of its shows, soonest to air first, and of no other channel's", async () => {
    const { server, breakDetector, status, checked } = await setUp();
    // Filler is not commercials, so this channel's shows stay unchecked.
    await putBucket(server, "/channels/second/buckets/filler", ADS);
    await expect(status()).resolves.toMatchObject({
      state: "nothing_to_check",
    });

    await putBucket(server, COMMERCIALS, ADS);
    for (const count of [1, 2, 3]) {
      await vi.waitFor(() => expect(breakDetector.started).toHaveLength(count));
      breakDetector.started[count - 1]?.resolve(FOUND);
    }

    await vi.waitFor(async () =>
      expect(await status()).toMatchObject({
        state: "caught_up",
        counts: { checked: 3 },
      }),
    );
    // The first airs now, so breaks could only reach its next airing.
    expect(checked()).toEqual(["item-002", "item-003", "item-001"]);
  });

  it("are reported as work to start until it has started by itself", async () => {
    const { server, breakDetector, status, checked } = await setUp();
    // Holds the only place, so no show of the channel's can start yet.
    await send(server, "POST", "/break-scan/requests", {
      kind: "items",
      mediaItemIds: ["other"],
    });
    await vi.waitFor(() => expect(checked()).toEqual(["other"]));

    await putBucket(server, COMMERCIALS, ADS);
    await expect(status()).resolves.toMatchObject({
      ...ANSWER,
      state: "running",
    });

    breakDetector.started[0]?.resolve(FOUND);
    await vi.waitFor(() => expect(checked()).toEqual(["other", "item-002"]));
    breakDetector.started[1]?.resolve(FOUND);
    await vi.waitFor(() => expect(checked()).toHaveLength(3));
    await expect(status()).resolves.toMatchObject({
      state: "running",
      hasStartedUnasked: true,
    });
  });

  it("wait for a media scan, and say what they will start after it", async () => {
    const { server, dependencies, breakDetector, status } = await setUp();
    const scanning = vi
      .spyOn(dependencies.scanner, "isAnyRootScanning")
      .mockReturnValue(true);

    await putBucket(server, COMMERCIALS, ADS);
    await expect(status()).resolves.toMatchObject({
      ...ANSWER,
      state: "waiting_for_media_scan",
    });

    scanning.mockRestore();
    dependencies.breakScans.lookAgain();
    await vi.waitFor(() => expect(breakDetector.started).toHaveLength(1));
    breakDetector.started[0]?.resolve(FOUND);
    await vi.waitFor(async () =>
      expect(await status()).toMatchObject({
        state: "running",
        hasStartedUnasked: true,
      }),
    );
  });

  it("count their channel's shows at once while paused, and not once removed", async () => {
    const { server, breakDetector, status } = await setUp();
    await send(server, "POST", "/break-scan/pause");

    await putBucket(server, COMMERCIALS, ADS);
    await expect(status()).resolves.toMatchObject({
      state: "paused",
      uncheckedShows: { count: 3, channelNumber: channelFixture.number },
    });

    await putBucket(server, COMMERCIALS, []);
    await expect(status()).resolves.toMatchObject({
      state: "paused",
      uncheckedShows: { count: 0, channelNumber: null },
    });
    await send(server, "POST", "/break-scan/resume");
    await expect(status()).resolves.toMatchObject({
      state: "nothing_to_check",
    });
    expect(breakDetector.started).toEqual([]);
  });
});
