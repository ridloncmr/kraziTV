import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { MediaProbeError } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import { removeFromCatalog } from "../catalog-removal/writes/remove-from-catalog.js";
import {
  FADE,
  FOUND,
  HOUR,
  MINUTE,
  TWO_MARKS,
} from "../testing/break-scan-setup.js";
import {
  animeRootFixture,
  FIXTURE_TIME,
  itemFixtureAt,
  rootFixture,
} from "../testing/catalog-fixtures.js";
import {
  assignmentFixture,
  assignmentMemberFixture,
  channelFixture,
} from "../testing/channel-fixtures.js";
import {
  idOf,
  setUpBreakScanChannel,
  STAMP,
} from "../testing/break-scan-channel-setup.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { createBarrier } from "../testing/test-barrier.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const UNKNOWN = { probed_file_size: null, probed_file_modified_at: null };

describe("BreakScanService, unasked", () => {
  it("checks a channel's shows, soonest to air first and then the rest, and no others", async () => {
    const context = await setUpBreakScanChannel();
    const { db, airs, addToChannel } = context;
    await addToChannel("c");
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "no-commercials", number: "70" })
      .execute();
    // "b" airs now, so new break points could only matter to its next airing.
    await airs("b", 0);
    await airs("b", 9);
    await airs("c", 5);
    await airs("a", 1, "no-commercials");

    context.service.lookAgain();
    await context.checkAll();

    expect(context.checked()).toEqual(["c", "b", "a"]);
  });

  it("checks what single-item assignments and unended reservations air", async () => {
    const context = await setUpBreakScanChannel();
    const { db } = context;
    await db.deleteFrom("media_collection_items").execute();
    await db
      .insertInto("programming_source_assignments")
      .values({
        ...assignmentFixture,
        id: "single",
        playback_mode: null,
        assignment_order: 1,
      })
      .execute();
    await db
      .insertInto("programming_assignment_members")
      .values({
        ...assignmentMemberFixture,
        assignment_id: "single",
        source_kind: "media_item",
        media_collection_id: null,
        media_item_id: "d",
      })
      .execute();
    for (const [id, item, endsAt] of [
      ["ended", "a", FIXTURE_TIME],
      ["coming", "c", FIXTURE_TIME + 3 * HOUR],
    ] as const) {
      await db
        .insertInto("reservations")
        .values({
          id,
          channel_id: channelFixture.id,
          starts_at: endsAt - HOUR,
          ends_at: endsAt,
          end_kind: "program_derived",
          source_kind: "media_items",
          media_collection_id: null,
          playback_mode: null,
          created_at: FIXTURE_TIME,
          updated_at: FIXTURE_TIME,
        })
        .execute();
      await db
        .insertInto("reservation_items")
        .values({ reservation_id: id, position: 0, media_item_id: item })
        .execute();
    }

    context.service.lookAgain();
    await context.checkAll();

    expect(context.checked()).toEqual(["d", "c"]);
  });

  it("leaves out missing files and those on a disabled media root, unless asked", async () => {
    const context = await setUpBreakScanChannel();
    const { db, service, addToChannel } = context;
    await db
      .insertInto("media_roots")
      .values({ ...animeRootFixture, enabled: 0 })
      .execute();
    await db
      .insertInto("media_items")
      .values(
        itemFixtureAt("off", "/media/anime/off.mkv", {
          ...STAMP,
          media_root_id: animeRootFixture.id,
        }),
      )
      .execute();
    await addToChannel("off");
    await context.setItem("a", { status: "missing" });

    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["b"]);

    await service.request("off");
    await context.checkAll();
    expect(context.checked()).toEqual(["b", "off"]);
  });

  it("never checks an unchanged file twice, but checks a changed one again", async () => {
    const context = await setUpBreakScanChannel();
    const { service, detector } = context;
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    (await context.started(2)).reject(new TypeError("a bug"));
    await context.settled("b");

    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b"]);

    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b", "a"]);
  });

  it.each([
    ["few", []],
    ["enough", TWO_MARKS],
  ])(
    "keeps what a check of a file in an unknown state found once a scan catalogs that state, with %s marks",
    async (_, marks) => {
      const context = await setUpBreakScanChannel();
      const { service, setItem } = context;
      await setItem("b", { status: "missing" });
      await setItem("a", UNKNOWN);
      await context.readChapters("a", marks);
      await service.request("a");
      await context.checkAll();
      const found = await service.read("a");
      expect(found).toMatchObject({
        state: "checked",
        usesChapterMarks: false,
      });

      await setItem("a", STAMP);
      service.lookAgain();
      await context.checkAll();

      expect(context.checked()).toEqual(["a"]);
      await expect(service.read("a")).resolves.toEqual(found);
    },
  );

  it("checks a file checked in an unknown state again once a scan catalogs another", async () => {
    const context = await setUpBreakScanChannel();
    const { service, setItem, detector } = context;
    await setItem("b", { status: "missing" });
    await setItem("a", UNKNOWN);
    service.lookAgain();
    await context.checkAll();

    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    service.lookAgain();
    await context.checkAll();

    expect(context.checked()).toEqual(["a", "a"]);
  });

  it("checks a file again whose length a scan corrected, with its state, during its check", async () => {
    const context = await setUpBreakScanChannel();
    const { service, setItem } = context;
    await setItem("b", { status: "missing" });
    await setItem("a", UNKNOWN);
    service.lookAgain();
    const first = await context.started(1);
    // The disk never changed, but the check was measured with the old length.
    await setItem("a", { ...STAMP, duration_ms: HOUR });
    service.lookAgain();
    first.resolve(FOUND);

    (await context.started(2)).resolve(FOUND);
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "a"]);
    await expect(service.read("a")).resolves.toMatchObject({
      state: "checked",
    });
  });

  it("keeps what an earlier check found when a later one can read no state", async () => {
    const context = await setUpBreakScanChannel();
    const { service, setItem, detector } = context;
    await setItem("b", { status: "missing" });
    await setItem("a", UNKNOWN);
    await context.readChapters("a", TWO_MARKS);
    await service.request("a");
    await context.checkAll();
    detector.stamp = { fileSize: null, fileModifiedAt: null };
    await service.request("a");
    await vi.waitFor(() => expect(context.timers.delays).toEqual([HOUR]));

    await setItem("a", STAMP);

    await expect(service.read("a")).resolves.toMatchObject({
      usesChapterMarks: false,
      breakPoints: [FADE, {}, {}],
    });
  });

  it("checks a file again whose state no check could read once the catalog knows it", async () => {
    const context = await setUpBreakScanChannel();
    const { service, setItem, detector } = context;
    await setItem("b", { status: "missing" });
    await setItem("a", UNKNOWN);
    const { stamp } = detector;
    detector.stamp = { fileSize: null, fileModifiedAt: null };
    service.lookAgain();
    await vi.waitFor(() => expect(context.timers.delays).toEqual([HOUR]));
    expect(context.checked()).toEqual([]);

    detector.stamp = stamp;
    await setItem("a", STAMP);
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["a"]);
  });

  it("skips a file with enough chapter marks, and checks it when asked", async () => {
    const context = await setUpBreakScanChannel();
    const { service, detector } = context;
    await context.readChapters("a", TWO_MARKS);

    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["b"]);
    expect(detector.chapterReads).toEqual(["/media/movies/b.mkv"]);
    await expect(service.read("a")).resolves.toMatchObject({
      state: "unchecked",
      usesChapterMarks: true,
    });

    await service.request("a");
    await context.checkAll();
    expect(context.checked()).toEqual(["b", "a"]);
  });

  it("reads chapters no scan has read once, before deciding whether to decode", async () => {
    const context = await setUpBreakScanChannel();
    const { service, detector } = context;
    detector.chapters.set("/media/movies/a.mkv", TWO_MARKS);

    service.lookAgain();
    await context.checkAll();
    service.lookAgain();
    await context.checkAll();

    expect(context.checked()).toEqual(["b"]);
    expect(detector.chapterReads).toEqual([
      "/media/movies/a.mkv",
      "/media/movies/b.mkv",
    ]);
    await expect(service.read("a")).resolves.toMatchObject({
      state: "unchecked",
      usesChapterMarks: true,
      breakPoints: TWO_MARKS.map((chapter) => ({ chapter })),
    });
  });

  it("checks a file whose own marks are enough when it was asked for as they were read", async () => {
    const context = await setUpBreakScanChannel();
    const { service, detector } = context;
    detector.chapters.set("/media/movies/a.mkv", TWO_MARKS);
    const { promise, resolve } = Promise.withResolvers<void>();
    const readChapters = detector.readChapters;
    const held = vi.fn(async (path: string) => {
      await promise;
      return readChapters(path);
    });
    const slow = context.boot(
      Object.assign(new ControlledBreakDetector(), { readChapters: held }),
    );
    slow.lookAgain();
    await vi.waitFor(() => expect(held).toHaveBeenCalledOnce());

    await slow.request("a");
    resolve();

    await vi.waitFor(async () =>
      expect(await slow.read("a")).toMatchObject({
        request: "checking",
        usesChapterMarks: true,
      }),
    );
    await slow.shutdown();
    await expect(service.read("a")).resolves.toMatchObject({
      request: "waiting",
    });
  });

  it("never decodes a file with enough marks when the order is worked out as they are read", async () => {
    const context = await setUpBreakScanChannel(2);
    const { breaks } = context;
    await context.setItem("b", { status: "missing" });
    const detector = new ControlledBreakDetector();
    detector.chapters.set("/media/movies/a.mkv", TWO_MARKS);
    const { promise, resolve } = Promise.withResolvers<void>();
    const { readChapters } = detector;
    const held = vi.fn(async (path: string) => {
      await promise;
      return readChapters(path);
    });
    const service = context.boot(
      Object.assign(detector, { readChapters: held }),
    );
    service.lookAgain();
    await vi.waitFor(() => expect(held).toHaveBeenCalledOnce());

    const findFilesLeft = vi.spyOn(breaks, "findFilesLeft");
    const findLeft = vi.spyOn(breaks, "findLeft");
    service.lookAgain();
    await vi.waitFor(() => expect(findFilesLeft).toHaveBeenCalledOnce());
    // Still listed, since nothing has read its chapters yet.
    await expect(findFilesLeft.mock.results[0]?.value).resolves.toEqual([
      { mediaItemId: "a", nextAirsAt: null },
    ]);
    resolve();

    await vi.waitFor(() =>
      expect(findLeft).toHaveBeenCalledWith("a", FIXTURE_TIME),
    );
    await expect(findLeft.mock.results[0]?.value).resolves.toBeUndefined();
    await service.shutdown();
    expect(detector.started).toEqual([]);
    await expect(service.read("a")).resolves.toMatchObject({
      state: "unchecked",
      usesChapterMarks: true,
    });
  });

  it.each([
    [
      "its marks became breaks enough",
      ({ db }: Awaited<ReturnType<typeof setUpBreakScanChannel>>) =>
        db
          .updateTable("content_facts")
          .set({ content_type: "episode" })
          .where("media_item_id", "=", "b")
          .execute(),
    ],
    [
      "its media root was disabled",
      ({ db }: Awaited<ReturnType<typeof setUpBreakScanChannel>>) =>
        db.updateTable("media_roots").set({ enabled: 0 }).execute(),
    ],
  ])("passes over a file still in the order once %s", async (_, change) => {
    const context = await setUpBreakScanChannel();
    const { service, db, breaks } = context;
    // Enough for a show of this length, and too few for a movie.
    await context.readChapters("b", [
      { startMs: 5 * MINUTE, title: "One" },
      { startMs: 60 * MINUTE, title: "Two" },
    ]);
    await db
      .insertInto("content_facts")
      .values({ media_item_id: "b", content_type: "movie", genres: "[]" })
      .execute();
    service.lookAgain();
    const first = await context.started(1);
    const findLeft = vi.spyOn(breaks, "findLeft");
    await change(context);
    first.resolve(FOUND);

    await vi.waitFor(() =>
      expect(findLeft).toHaveBeenCalledWith("b", FIXTURE_TIME),
    );
    await service.shutdown();
    expect(context.checked()).toEqual(["a"]);
  });

  it("records a file whose chapters cannot be read as failed, without decoding it", async () => {
    const context = await setUpBreakScanChannel();
    const { detector } = context;
    const broken = Object.assign(new ControlledBreakDetector(), {
      readChapters: () =>
        Promise.reject(
          new MediaProbeError("timed_out", "ffprobe timed out after 30000 ms"),
        ),
    });
    const service = context.boot(broken);

    service.lookAgain();

    await vi.waitFor(async () =>
      expect(await context.scanRows()).toMatchObject([
        { state: "failed", failure_reason: "ffprobe timed out after 30000 ms" },
        { state: "failed" },
      ]),
    );
    expect(broken.started).toEqual([]);
    expect(detector.started).toEqual([]);
    await service.shutdown();
  });

  it("checks a requested file before what it chose itself", async () => {
    const context = await setUpBreakScanChannel();
    const { service } = context;
    service.lookAgain();
    const first = await context.started(1);
    await expect(service.read("a")).resolves.toMatchObject({
      request: "checking",
    });
    await service.request("d");
    first.resolve(FOUND);
    await context.checkAll();

    expect(context.checked()).toEqual(["a", "d", "b"]);
  });

  it.each([
    ["the order is worked out", "findFilesLeft"],
    ["the next file is read", "findLeft"],
  ] as const)(
    "checks a file requested while %s before the one being chosen",
    async (_, read) => {
      const context = await setUpBreakScanChannel();
      const { service, breaks } = context;
      const barrier = createBarrier();
      const answer = breaks[read].bind(breaks) as (
        ...given: unknown[]
      ) => Promise<never>;
      vi.spyOn(breaks, read).mockImplementationOnce(
        async (...given: unknown[]) => {
          const answered = await answer(...given);
          await barrier.wait();
          return answered;
        },
      );
      service.lookAgain();
      await barrier.reached;
      await expect(service.request("d")).resolves.toBe("requested");
      barrier.release();

      await context.checkAll();
      expect(context.checked()).toEqual(["d", "a", "b"]);
    },
  );

  it("checks a requested file first when a choice ends just as the request is stored", async () => {
    const context = await setUpBreakScanChannel();
    const { service, breaks } = context;
    const barrier = createBarrier();
    const findLeft = breaks.findLeft.bind(breaks);
    vi.spyOn(breaks, "findLeft").mockImplementationOnce(async (...given) => {
      const target = await findLeft(...given);
      await barrier.wait();
      return target;
    });
    const request = breaks.request.bind(breaks);
    vi.spyOn(breaks, "request").mockImplementationOnce(async (...given) => {
      const answer = await request(...given);
      // Committed, and the choice ends before the service hears so.
      barrier.release();
      await flushMicrotasks(20);
      return answer;
    });
    service.lookAgain();
    await barrier.reached;

    await service.request("d");

    await context.checkAll();
    expect(context.checked()).toEqual(["d", "a", "b"]);
  });

  it("checks a file requested while others are passed over first", async () => {
    const context = await setUpBreakScanChannel();
    const { service, breaks, setItem, addToChannel } = context;
    await addToChannel("c");
    service.lookAgain();
    const first = await context.started(1);
    await setItem("b", { status: "missing" });
    const barrier = createBarrier();
    const findLeft = breaks.findLeft.bind(breaks);
    vi.spyOn(breaks, "findLeft").mockImplementationOnce(async (...given) => {
      const target = await findLeft(...given);
      await barrier.wait();
      return target;
    });
    first.resolve(FOUND);
    await barrier.reached;
    await service.request("d");
    barrier.release();

    await context.started(2);
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "d", "c"]);
  });

  it.each([
    ["the order is worked out", "findFilesLeft"],
    ["the next file is read", "findLeft"],
  ] as const)(
    "checks a requested file that a scan brings back while %s first",
    async (_, read) => {
      const context = await setUpBreakScanChannel();
      const { service, breaks, scan, setItem } = context;
      service.lookAgain();
      const first = await context.started(1);
      await service.request("d");
      await setItem("d", { status: "missing" });
      const barrier = createBarrier();
      const answer = breaks[read].bind(breaks) as (
        ...given: unknown[]
      ) => Promise<never>;
      vi.spyOn(breaks, read).mockImplementationOnce(
        async (...given: unknown[]) => {
          const answered = await answer(...given);
          await barrier.wait();
          return answered;
        },
      );
      // So the order is worked out again once the first check ends.
      service.lookAgain();
      first.resolve(FOUND);
      await barrier.reached;
      // A whole scan sees the file again, ends, and says so.
      scan.running = true;
      await setItem("d", { status: "available" });
      scan.running = false;
      service.lookAgain();
      barrier.release();

      await context.checkAll();
      expect(context.checked()).toEqual(["a", "d", "b"]);
    },
  );

  it("checks a file asked for again once its check ends, before passing over more", async () => {
    const context = await setUpBreakScanChannel(2);
    const { service, detector, breaks, setItem, addToChannel } = context;
    await addToChannel("c");
    await addToChannel("d");
    // Nothing to read first, so its check would show at once if it started.
    await context.readChapters("d", []);
    service.lookAgain();
    await context.started(2);
    const [a, b] = detector.started;
    await service.request("a");
    await setItem("c", { status: "missing" });
    const barrier = createBarrier();
    const findLeft = breaks.findLeft.bind(breaks);
    vi.spyOn(breaks, "findLeft").mockImplementationOnce(async (...given) => {
      const target = await findLeft(...given);
      await barrier.wait();
      return target;
    });
    b?.resolve(FOUND);
    await barrier.reached;
    // The request outlives the check only when the file changed under it.
    await context.catalogNewVersion();
    detector.stamps.set("/media/movies/a.mkv", {
      fileSize: 900,
      fileModifiedAt: 2_600,
    });
    a?.resolve(FOUND);
    await vi.waitFor(async () =>
      expect((await service.read("a"))?.request).toBe("waiting"),
    );
    barrier.release();

    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b", "a", "d"]);
  });

  it("does not look for requests again before every file it passes over", async () => {
    const context = await setUpBreakScanChannel();
    const { service, breaks, db, addToChannel } = context;
    await addToChannel("c");
    await addToChannel("d");
    service.lookAgain();
    const first = await context.started(1);
    // On a busy machine the check could end before the look that started it, and
    // that look would then search once more. Its turn comes before this one.
    await yieldToEventLoop();
    await db.updateTable("media_roots").set({ enabled: 0 }).execute();
    const findLeft = vi.spyOn(breaks, "findLeft");
    const findNextRequested = vi.spyOn(breaks, "findNextRequested");
    first.resolve(FOUND);
    await vi.waitFor(() =>
      expect(findLeft).toHaveBeenCalledWith("d", FIXTURE_TIME),
    );
    await service.shutdown();
    expect(findNextRequested).toHaveBeenCalledTimes(1);
  });

  it("follows a change to the channel's shows and to the schedule", async () => {
    const context = await setUpBreakScanChannel();
    const { service, clock, airs, addToChannel } = context;
    await addToChannel("c");
    service.lookAgain();
    const first = await context.started(1);
    await addToChannel("d");
    await airs("d", 2);
    service.lookAgain();
    first.resolve(FOUND);
    const second = await context.started(2);
    expect(context.checked()).toEqual(["a", "d"]);

    // Nobody says so when the schedule only grows, so the order goes stale.
    await airs("c", 3);
    clock.advance(HOUR);
    second.resolve(FOUND);
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "d", "c", "b"]);
  });

  it("chooses nothing more of a channel that is deleted", async () => {
    const context = await setUpBreakScanChannel();
    const { service, db, channelIds, breaks } = context;
    service.lookAgain();
    const first = await context.started(1);

    await db.deleteFrom("channels").execute();
    channelIds.length = 0;
    const findFilesLeft = vi.spyOn(breaks, "findFilesLeft");
    service.lookAgain();
    first.resolve(FOUND);

    await vi.waitFor(() => expect(findFilesLeft).toHaveBeenCalled());
    await service.shutdown();
    expect(context.checked()).toEqual(["a"]);
  });

  it("drops an order that a change overtook while it was worked out", async () => {
    const context = await setUpBreakScanChannel();
    const { service, breaks } = context;
    const barrier = createBarrier();
    const findFilesLeft = breaks.findFilesLeft.bind(breaks);
    vi.spyOn(breaks, "findFilesLeft").mockImplementationOnce(
      async (...given) => {
        const left = await findFilesLeft(...given);
        await barrier.wait();
        return left;
      },
    );
    service.lookAgain();
    await barrier.reached;
    // "a" still needs a check, but no channel with commercials plays it now.
    await context.db
      .deleteFrom("media_collection_items")
      .where("media_item_id", "=", "a")
      .execute();
    service.lookAgain();
    barrier.release();

    await context.checkAll();
    expect(context.checked()).toEqual(["b"]);
  });

  it("runs as many as it may at once, never the same file twice", async () => {
    const context = await setUpBreakScanChannel(2);
    const { service, addToChannel } = context;
    await addToChannel("c");
    service.lookAgain();
    service.lookAgain();
    await context.started(2);
    await service.request("a");
    service.lookAgain();
    await flushMicrotasks(20);
    expect(context.checked()).toEqual(["a", "b"]);

    context.detector.started[1]?.resolve(FOUND);
    await context.started(3);
    expect(context.checked()).toEqual(["a", "b", "c"]);
    context.detector.started[0]?.resolve(FOUND);
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b", "c"]);
  });

  it("checks a file again whose new version a scan cataloged during its check", async () => {
    const context = await setUpBreakScanChannel();
    const { service, detector } = context;
    await context.setItem("b", { status: "missing" });
    service.lookAgain();
    const old = await context.started(1);
    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    // As the scan does on ending, while the old check still runs.
    service.lookAgain();
    old.resolve(FOUND);

    (await context.started(2)).resolve({ ...FOUND, candidates: [FADE] });
    await vi.waitFor(async () =>
      expect(await context.scanRows()).toMatchObject([
        { state: "checked", probed_file_size: 900 },
      ]),
    );
  });

  it("loses only the files in progress to a restart", async () => {
    const context = await setUpBreakScanChannel(2);
    const { service, addToChannel } = context;
    await addToChannel("c");
    await addToChannel("d");
    service.lookAgain();
    (await context.started(2)).resolve(FOUND);
    const third = await context.started(3);
    await service.shutdown();
    expect(third.stop.signal.aborted).toBe(true);
    await expect(context.scanRows()).resolves.toMatchObject([
      { media_item_id: "a", state: "unchecked", tries: 0 },
      { media_item_id: "b", state: "checked" },
      { media_item_id: "c", state: "unchecked", tries: 0 },
    ]);

    const next = new ControlledBreakDetector();
    const rebooted = context.boot(next);
    rebooted.lookAgain();
    await vi.waitFor(() => expect(next.started).toHaveLength(2));
    for (const check of next.started) check.resolve(FOUND);
    await vi.waitFor(() => expect(next.started).toHaveLength(3));
    expect(next.started.map(({ path }) => idOf(path)).sort()).toEqual([
      "a",
      "c",
      "d",
    ]);
    await rebooted.shutdown();
  });

  it("stores nothing for a file removed during its check, and stops only that one", async () => {
    const context = await setUpBreakScanChannel(2);
    const { service, db } = context;
    service.lookAgain();
    await context.started(2);
    const [a, b] = context.detector.started;

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, FIXTURE_TIME),
    );
    service.stopRemoved({ mediaItemIds: ["a"] });

    expect(a?.stop.signal.aborted).toBe(true);
    expect(b?.stop.signal.aborted).toBe(false);
    b?.resolve(FOUND);
    await vi.waitFor(async () =>
      expect(await context.scanRows()).toMatchObject([{ media_item_id: "b" }]),
    );
  });
});

describe("BreakScanService.countScanned", () => {
  const SCANNED = { mediaRootId: rootFixture.id, scannedAt: FIXTURE_TIME };

  it("counts the scan's files that wait for a check, chosen or asked for, once each", async () => {
    const context = await setUpBreakScanChannel();
    const { service, scan, readChapters } = context;
    // The scan that asks is still running, so nothing starts meanwhile.
    scan.running = true;
    await readChapters("b", TWO_MARKS);
    await expect(service.countScanned(SCANNED)).resolves.toBe(1);

    await service.request("a");
    await service.request("d");
    await expect(service.countScanned(SCANNED)).resolves.toBe(2);
  });

  it("leaves out files that this scan did not read or that are checked", async () => {
    const context = await setUpBreakScanChannel();
    const { service, setItem } = context;
    await setItem("a", { last_seen_at: FIXTURE_TIME - 1 });
    await expect(service.countScanned(SCANNED)).resolves.toBe(1);
    await expect(
      service.countScanned({ ...SCANNED, mediaRootId: "another" }),
    ).resolves.toBe(0);

    service.lookAgain();
    await context.checkAll();
    await expect(service.countScanned(SCANNED)).resolves.toBe(0);
  });

  it("counts none while paused, when nothing will be checked by itself", async () => {
    const { service } = await setUpBreakScanChannel();
    await service.pause();
    await expect(service.countScanned(SCANNED)).resolves.toBe(0);

    await service.resume();
    await expect(service.countScanned(SCANNED)).resolves.toBe(2);
  });
});
