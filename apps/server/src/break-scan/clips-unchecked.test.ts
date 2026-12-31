import type { ClipType } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaItemRepository } from "../media-items/persistence/media-item-repository.js";
import {
  setUpBreakScanChannel,
  STAMP,
} from "../testing/break-scan-channel-setup.js";
import { failure, FOUND } from "../testing/break-scan-setup.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  rootFixture,
} from "../testing/catalog-fixtures.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import type { AskedFiles } from "./contracts.js";
import { BreakScanOverview } from "./overview/break-scan-overview.js";

afterEach(cleanUpTestEnvironment);

const NEVER_CHECKED: ClipType[] = [
  "commercial",
  "filler",
  "promo",
  "bumper",
  "station_id",
  "infomercial",
];

type Check = Awaited<
  ReturnType<Awaited<ReturnType<typeof setUpBreakScanChannel>>["started"]>
>;

/** Starts the channel setup, where "a" and "b" are to be checked unasked. */
async function setUp() {
  const context = await setUpBreakScanChannel();
  context.detector.loudnessLufs = -20;
  const { db, service, clock } = context;
  const overview = new BreakScanOverview({
    db,
    breakScans: service,
    mediaItems: new MediaItemRepository(db),
    now: clock.now,
  });
  return {
    ...context,
    overview,
    /** Gives an item a type as a type route does, which then has the service look again. */
    setType: async (id: string, clipType: ClipType) => {
      await context.setItem(id, { effective_clip_type: clipType });
      service.lookAgain();
    },
    /** Every list's files, by ID. */
    lists: async () => {
      const ids = async (list: "checking" | "up_next" | "checked" | "failed") =>
        (
          await overview.list({ list, search: "", limit: 50, offset: 0 })
        ).files.map(({ item }) => item.id);
      return {
        checking: await ids("checking"),
        up_next: await ids("up_next"),
        checked: await ids("checked"),
        failed: await ids("failed"),
      };
    },
  };
}

describe("BreakScanService, with files that are no shows", () => {
  it.each(NEVER_CHECKED)("never checks a %s unasked", async (clipType) => {
    const context = await setUp();
    await context.setType("a", clipType);
    await context.checkAll();
    expect(context.checked()).toEqual(["b"]);
    await expect(
      context.service.countScanned({
        mediaRootId: rootFixture.id,
        scannedAt: FIXTURE_TIME,
      }),
    ).resolves.toBe(0);
  });

  it("refuses to check one at once or next, asked for before or not", async () => {
    const context = await setUp();
    const { service } = context;
    await service.pause();
    await service.requestMany({ kind: "items", mediaItemIds: ["b"] }, false);
    for (const id of ["a", "b"]) {
      await context.setType(id, "commercial");
      await expect(service.request(id)).resolves.toBe("not_a_show");
      await expect(service.checkNext(id)).resolves.toBe("not_a_show");
    }
    expect(await context.requested()).toEqual(["b"]);
    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual([]);
  });

  it.each<[string, AskedFiles, string[]]>([
    [
      "picked files",
      { kind: "items", mediaItemIds: ["a", "b", "c"] },
      ["b", "c"],
    ],
    [
      "a media root",
      { kind: "media_root", mediaRootId: rootFixture.id },
      ["b", "c"],
    ],
    [
      "a folder",
      {
        kind: "folder",
        folderRootId: rootFixture.id,
        folderPath: rootFixture.path,
      },
      ["b", "c"],
    ],
    [
      "a collection",
      { kind: "collection", mediaCollectionId: collectionFixture.id },
      ["b"],
    ],
    ["the library", { kind: "library" }, ["b", "c"]],
  ])("neither counts nor checks one of %s", async (_, files, shows) => {
    const context = await setUp();
    const { service } = context;
    // Only what is asked for is checked.
    context.channelIds.length = 0;
    await context.setType("a", "commercial");
    await context.setType("d", "infomercial");

    await expect(service.countAsked(files)).resolves.toEqual({
      fileCount: shows.length,
      chapterMarkFileCount: 0,
      unreadChapterFileCount: shows.length,
    });
    for (const isIncluded of [false, true]) {
      await service.pause();
      await expect(service.requestMany(files, isIncluded)).resolves.toBe(
        shows.length,
      );
      expect(await context.requested()).toEqual(shows);
      await context.db.deleteFrom("media_break_requests").execute();
    }
    await service.requestMany(files, false);
    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(shows);
  });
});

describe("BreakScanService, asked for a show that becomes a clip", () => {
  const ask = {
    "at once": (service) => service.request("d"),
    "among many": (service) => service.requestMany({ kind: "library" }, false),
    "among many, chapter marks included": (service) =>
      service.requestMany({ kind: "library" }, true),
  } satisfies Record<
    string,
    (service: Awaited<ReturnType<typeof setUp>>["service"]) => Promise<unknown>
  >;

  it.each(Object.entries(ask))(
    "is not waiting any more, and drops what was asked %s at its turn",
    async (_, request) => {
      const context = await setUp();
      const { service, scan } = context;
      context.channelIds.length = 0;
      scan.running = true;
      await request(service);
      await expect(service.read("d")).resolves.toMatchObject({
        request: "waiting",
      });

      await context.setType("d", "commercial");
      await expect(service.read("d")).resolves.toMatchObject({ request: null });
      expect((await context.lists()).up_next).not.toContain("d");
      expect(await context.requested()).toContain("d");

      scan.running = false;
      service.lookAgain();
      await context.checkAll();
      expect(context.checked()).not.toContain("d");
      expect(await context.requested()).toEqual([]);
    },
  );

  it.each(Object.entries(ask))(
    "still checks what was asked %s when it is a show again before its turn",
    async (_, request) => {
      const context = await setUp();
      const { service, scan } = context;
      scan.running = true;
      await request(service);
      await context.setType("d", "commercial");
      await context.setType("d", "show");
      scan.running = false;
      service.lookAgain();
      await context.checkAll();
      expect(context.checked()).toContain("d");
    },
  );

  it("does not start a check of one that became a clip as it was chosen", async () => {
    const context = await setUp();
    const { service, breaks } = context;
    context.channelIds.length = 0;
    const barrier = createBarrier();
    const startTry = breaks.startTry.bind(breaks);
    vi.spyOn(breaks, "startTry").mockImplementationOnce(async (...args) => {
      await barrier.wait();
      return startTry(...args);
    });
    await service.request("d");
    await barrier.reached;
    await context.setItem("d", { effective_clip_type: "commercial" });
    barrier.release();

    await vi.waitFor(async () => expect(await context.requested()).toEqual([]));
    await service.shutdown();
    expect(context.checked()).toEqual([]);
    expect(await context.scanRows()).toEqual([]);
  });

  it("makes no retry of one that failed once, and drops the request for it", async () => {
    const context = await setUp();
    const { service } = context;
    context.channelIds.length = 0;
    await service.request("d");
    (await context.started(1)).reject(failure());
    await vi.waitFor(async () =>
      expect(await context.scanRows()).toMatchObject([
        { state: "failed", tries: 1 },
      ]),
    );
    await context.setType("d", "commercial");
    await expect(context.overview.status()).resolves.toMatchObject({
      waiting: { forRetry: 0, forFile: 0 },
    });

    await context.passAnHour();
    await vi.waitFor(async () => expect(await context.requested()).toEqual([]));
    await service.shutdown();
    expect(context.checked()).toEqual(["d"]);
  });

  it("drops a request for one that has had every try", async () => {
    const context = await setUp();
    const { service, db } = context;
    context.channelIds.length = 0;
    await service.pause();
    await service.requestMany({ kind: "items", mediaItemIds: ["d"] }, false);
    await db
      .insertInto("media_break_scans")
      .values({
        media_item_id: "d",
        state: "failed",
        failure_reason: "FFmpeg failed",
        tries: 2,
        finished_at: FIXTURE_TIME,
        ...STAMP,
      })
      .execute();
    await context.setType("d", "commercial");
    await service.resume();
    await vi.waitFor(async () => expect(await context.requested()).toEqual([]));
  });
});

describe("BreakScanService, with a check under way as types change", () => {
  it.each([
    ["asked for", true],
    ["chosen by kraziTV", false],
  ])(
    "stops one %s whose file becomes a clip, and starts the next",
    async (_, isRequested) => {
      const context = await setUp();
      const { service } = context;
      if (isRequested) await service.request("a");
      else service.lookAgain();
      const check = await context.started(1);
      expect(context.checked()).toEqual(["a"]);

      // Another file's type says nothing about this one.
      await context.setType("d", "commercial");
      await service.read("a");
      expect(check.stop.signal.aborted).toBe(false);

      await context.setType("a", "commercial");
      const next = await context.started(2);
      expect(check.stop.signal.aborted).toBe(true);
      expect(context.checked()).toEqual(["a", "b"]);
      expect(await context.requested()).toEqual([]);
      const rows = await context.scanRows();
      expect(rows.find((row) => row.media_item_id === "a")).toMatchObject({
        state: "unchecked",
        tries: 0,
      });

      // A show again, it is looked for without anyone asking.
      await context.setType("a", "show");
      next.resolve(FOUND);
      (await context.started(3)).resolve(FOUND);
      expect(context.checked()).toEqual(["a", "b", "a"]);
      await expect(context.settled("a")).resolves.toMatchObject({
        state: "checked",
      });
      expect(context.log.lines).toEqual([]);
    },
  );
});

describe("BreakScanService, with a check that ends as its file becomes a clip", () => {
  it.each([
    ["found breaks", (check: Check) => check.resolve(FOUND)],
    ["failed", (check: Check) => check.reject(failure())],
  ])("stores nothing and counts no try when it %s", async (_, end) => {
    const context = await setUp();
    const { service, breaks } = context;
    const barrier = createBarrier();
    const finish = breaks.finish.bind(breaks);
    vi.spyOn(breaks, "finish").mockImplementationOnce(async (...given) => {
      await barrier.wait();
      return finish(...given);
    });
    service.lookAgain();
    end(await context.started(1));
    await barrier.reached;

    // The type is stored, but the service has not been told to look again.
    await context.setItem("a", { effective_clip_type: "commercial" });
    barrier.release();

    // The next file starts only once the first one's end was handled.
    await context.started(2);
    expect(await context.scanRows()).toMatchObject([
      { media_item_id: "a", state: "unchecked", tries: 0 },
      { media_item_id: "b" },
    ]);
    expect(await context.candidates()).toEqual([]);
    await service.shutdown();
  });
});

describe("BreakScanOverview, with files that are no shows", () => {
  it("leaves them out of every list, count and filter, whatever was found before", async () => {
    const context = await setUp();
    const { service, overview, db } = context;
    await context.addToChannel("c");
    await context.addToChannel("d");
    await service.pause();
    const checked = {
      ...STAMP,
      finished_at: FIXTURE_TIME,
      tries: 0,
      rules_version: 1,
    };
    await db
      .insertInto("media_break_scans")
      .values([
        { media_item_id: "a", state: "checked", took_ms: 1, ...checked },
        {
          media_item_id: "b",
          state: "failed",
          failure_reason: "FFmpeg failed",
          tries: 2,
          finished_at: FIXTURE_TIME,
          ...STAMP,
        },
        {
          media_item_id: "d",
          state: "failed",
          failure_reason: "FFmpeg failed",
          tries: 1,
          finished_at: FIXTURE_TIME,
          ...STAMP,
        },
      ])
      .execute();
    await service.edit("a", { kind: "keep_whole", keepWhole: true });
    service.lookAgain();
    expect(await context.lists()).toEqual({
      checking: [],
      up_next: ["c"],
      checked: ["a"],
      failed: ["b"],
    });
    await expect(overview.status()).resolves.toMatchObject({
      waiting: { forRetry: 1 },
      totalCount: 2,
    });

    for (const id of ["a", "b", "c", "d"]) await context.setType(id, "promo");
    expect(await context.lists()).toEqual({
      checking: [],
      up_next: [],
      checked: [],
      failed: [],
    });
    await expect(overview.status()).resolves.toMatchObject({
      counts: { checking: 0, up_next: 0, checked: 0, failed: 0 },
      waiting: { forRetry: 0, forFile: 0 },
      uncheckedShows: { count: 0 },
      totalCount: 0,
      lastFinishedAt: null,
    });
    const edited = await overview.list({
      list: "checked",
      filter: "edited",
      search: "",
      limit: 50,
      offset: 0,
    });
    expect(edited.total).toBe(0);
  });
});
