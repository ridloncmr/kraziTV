import { afterEach, describe, expect, it, vi } from "vitest";

import {
  setUpBreakScanChannel,
  STAMP,
} from "../testing/break-scan-channel-setup.js";
import {
  failure,
  FADE,
  FOUND,
  GONE,
  HOUR,
  REST_MS,
  TWO_MARKS,
} from "../testing/break-scan-setup.js";
import { insertTitledItems } from "../testing/catalog-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import { endNeedlessRequests } from "./persistence/store-request.js";

afterEach(cleanUpTestEnvironment);

/** Starts the channel setup, where kraziTV checks "a" and then "b" unasked. */
async function setUp(maxRunning = 1) {
  const context = await setUpBreakScanChannel(maxRunning);
  const { service, detector, breaks, clock, db } = context;
  /** Waits until a check of an item left its row like this and gave up its place. */
  const left = (id: string, row: object) =>
    vi.waitFor(async () => {
      const rows = await context.scanRows();
      expect(rows.find((each) => each.media_item_id === id)).toMatchObject(row);
      expect((await service.read(id))?.request).not.toBe("checking");
    });
  /** Looks again, as when a scan ends, and expects that to start nothing. */
  const startsNothing = async () => {
    const before = detector.started.length;
    // A test may have spied on it already, whose earlier calls do not count.
    const findNext = vi.spyOn(breaks, "findNextRequested").mockClear();
    service.lookAgain();
    await vi.waitFor(() => expect(findNext).toHaveBeenCalled());
    await expect(findNext.mock.results[0]?.value).resolves.toBeUndefined();
    await flushMicrotasks(50);
    expect(detector.started).toHaveLength(before);
    findNext.mockRestore();
  };
  /** Stores a request that waits for a resume, as one for many files does. */
  const requestInBulk = (ids: string[], includesChapterMarks = 1) =>
    db
      .insertInto("media_break_requests")
      .values(
        ids.map((id) => ({
          media_item_id: id,
          goes_first: 0,
          runs_while_paused: 0,
          includes_chapter_marks: includesChapterMarks,
          requested_at: clock.now(),
        })),
      )
      .execute();
  return {
    ...context,
    left,
    startsNothing,
    requestInBulk,
  };
}

describe("BreakScanService, paused", () => {
  it("starts nothing before a resume, and then everything left", async () => {
    const context = await setUp();
    await context.service.pause();
    await context.startsNothing();

    await context.service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b"]);
  });

  it("stops every file in progress, gives back its try, and starts it over on resume", async () => {
    const context = await setUp(2);
    const { service, detector } = context;
    service.lookAgain();
    await context.started(2);

    await service.pause();

    expect(detector.started.map(({ stop }) => stop.signal.aborted)).toEqual([
      true,
      true,
    ]);
    for (const id of ["a", "b"]) {
      await context.left(id, {
        state: "unchecked",
        tries: 0,
        finished_at: null,
      });
    }
    await context.startsNothing();

    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b", "a", "b"]);
  });

  it("starts a stopped file over when resumed before its check has ended", async () => {
    const context = await setUp();
    const { service } = context;
    service.lookAgain();
    await context.started(1);

    await Promise.all([service.pause(), service.resume()]);

    await context.started(2);
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "a", "b"]);
  });

  it.each([
    ["finding a requested file", "findNextRequested"],
    ["working out the order", "findFilesLeft"],
    ["reading the next file", "findLeft"],
  ] as const)(
    "starts nothing when it comes while %s, and loses no file",
    async (_, read) => {
      const context = await setUp();
      const { service, breaks } = context;
      await context.requestInBulk(["d"]);
      if (read !== "findNextRequested") {
        await context.setItem("d", { status: "missing" });
      }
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
      await service.pause();
      barrier.release();

      await context.startsNothing();
      expect(context.detector.started).toEqual([]);
      await context.setItem("d", { status: "available" });
      await service.resume();
      await context.checkAll();
      expect(context.checked()).toEqual(["d", "a", "b"]);
    },
  );

  it("stops a check that has only counted its try", async () => {
    const context = await setUp();
    const { service, breaks } = context;
    const barrier = createBarrier();
    const startTry = breaks.startTry.bind(breaks);
    vi.spyOn(breaks, "startTry").mockImplementationOnce(async (...given) => {
      const isStarted = await startTry(...given);
      await barrier.wait();
      return isStarted;
    });
    service.lookAgain();
    await barrier.reached;

    await service.pause();
    barrier.release();

    await context.left("a", { state: "unchecked", tries: 0 });
    expect(context.detector.started).toEqual([]);
  });

  it("keeps a result that is being saved, and checks that file no more", async () => {
    const context = await setUp();
    const { service, breaks } = context;
    const barrier = createBarrier();
    const finish = breaks.finish.bind(breaks);
    vi.spyOn(breaks, "finish").mockImplementationOnce(async (...given) => {
      await barrier.wait();
      return finish(...given);
    });
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await barrier.reached;

    await service.pause();
    barrier.release();

    await context.left("a", { state: "checked", tries: 0 });
    await context.startsNothing();
    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b"]);
  });

  it("holds up a retry that comes due, which still counts the first failure", async () => {
    const context = await setUp();
    const { service } = context;
    await context.setItem("b", { status: "missing" });
    service.lookAgain();
    (await context.started(1)).reject(failure());
    await context.left("a", { state: "failed", tries: 1 });
    await service.pause();
    await context.passAnHour();
    await context.startsNothing();

    await service.resume();
    (await context.started(2)).reject(failure());
    await context.left("a", { state: "failed", tries: 2 });
  });

  it("gives back only the retry it stops, and starts it over with no hour's wait", async () => {
    const context = await setUp();
    const { service } = context;
    await context.setItem("b", { status: "missing" });
    service.lookAgain();
    (await context.started(1)).reject(failure());
    await context.left("a", { state: "failed", tries: 1 });
    await context.passAnHour();
    await context.started(2);

    await service.pause();
    await context.left("a", { state: "unchecked", tries: 1 });
    await service.resume();

    (await context.started(3)).reject(failure());
    await context.left("a", { state: "failed", tries: 2 });
  });

  it("holds up the files of a media root whose rest ends", async () => {
    const context = await setUp();
    const { service, detector, timers } = context;
    const { stamp } = detector;
    detector.stamp = GONE;
    detector.isRootListed = false;
    service.lookAgain();
    await vi.waitFor(() => expect(timers.delays).toEqual([REST_MS]));
    await context.left("a", { tries: 0 });

    await service.pause();
    detector.stamp = stamp;
    detector.isRootListed = true;
    timers.fire(REST_MS);
    await context.startsNothing();

    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b"]);
  });

  it("holds up a missing file that is looked for again after its hour", async () => {
    const context = await setUp();
    const { service, detector } = context;
    const { stamp } = detector;
    await context.setItem("b", { status: "missing" });
    detector.stamp = GONE;
    service.lookAgain();
    await context.left("a", { state: "unchecked", tries: 0 });

    await service.pause();
    detector.stamp = stamp;
    await context.passAnHour();
    await context.startsNothing();

    await service.resume();
    (await context.started(1)).resolve(FOUND);
    await context.left("a", { state: "checked" });
  });

  it("holds up the hourly look at a changed file", async () => {
    const context = await setUp();
    const { service, detector, breaks } = context;
    const { stamp } = detector;
    await context.setItem("b", { status: "missing" });
    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    service.lookAgain();
    await context.left("a", { state: "failed", tries: 0 });

    await service.pause();
    detector.stamp = stamp;
    const startTry = vi.spyOn(breaks, "startTry");
    await context.passAnHour();
    await context.startsNothing();
    expect(startTry).not.toHaveBeenCalled();

    await service.resume();
    (await context.started(1)).resolve(FOUND);
    await context.left("a", { state: "checked" });
  });

  it("outlasts a catalog scan, which outlasts a resume", async () => {
    const context = await setUp();
    const { service, scan, detector } = context;
    scan.running = true;
    await service.pause();
    scan.running = false;
    await context.startsNothing();

    scan.running = true;
    await service.resume();
    await flushMicrotasks(50);
    expect(detector.started).toEqual([]);
    scan.running = false;
    service.lookAgain();
    await context.started(1);
  });

  it("survives a restart, and resuming then goes on with what is left", async () => {
    const context = await setUp();
    const { service, breaks } = context;
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await context.started(2);
    await service.pause();
    await service.shutdown();

    const detector = new ControlledBreakDetector();
    const next = context.boot(detector);
    await next.load();
    const findNext = vi.spyOn(breaks, "findNextRequested");
    next.lookAgain();
    await vi.waitFor(() => expect(findNext).toHaveBeenCalled());
    await flushMicrotasks(50);
    expect(detector.started).toEqual([]);

    await next.resume();
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    expect(detector.started[0]?.path).toBe("/media/movies/b.mkv");
    await next.shutdown();

    const last = context.boot(new ControlledBreakDetector());
    await last.load();
    await expect(breaks.readPaused()).resolves.toBe(false);
    await last.shutdown();
  });

  it("gives a try back once when shutdown follows at once", async () => {
    const context = await setUp();
    const { service, timers } = context;
    await context.setItem("b", { status: "missing" });
    service.lookAgain();
    (await context.started(1)).reject(failure());
    await context.left("a", { state: "failed", tries: 1 });
    await context.passAnHour();
    await context.started(2);

    await service.pause();
    await service.shutdown();

    await expect(context.scanRows()).resolves.toMatchObject([
      { state: "unchecked", tries: 1 },
    ]);
    expect(timers.delays).toEqual([]);
  });
});

describe("BreakScanService, asked for one file while paused", () => {
  it("checks that file and no other", async () => {
    const context = await setUp(2);
    const { service } = context;
    await context.requestInBulk(["c"]);
    await service.pause();

    await service.request("d");
    (await context.started(1)).resolve(FOUND);

    await context.left("d", { state: "checked" });
    await context.startsNothing();
    expect(context.checked()).toEqual(["d"]);
    expect(await context.requested()).toEqual(["c"]);
  });

  it("keeps its earlier breaks through a failure, and still retries it after an hour", async () => {
    const context = await setUp();
    const { service } = context;
    await service.pause();
    await service.request("a");
    (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
    await context.left("a", { state: "checked" });

    await service.request("a");
    (await context.started(2)).reject(failure());
    await context.left("a", { state: "failed", tries: 1 });
    expect((await service.read("a"))?.breakPoints).toMatchObject([FADE]);

    await context.passAnHour();
    (await context.started(3)).reject(failure());
    await context.left("a", { state: "failed", tries: 2 });
    expect((await service.read("a"))?.breakPoints).toMatchObject([FADE]);
    expect(await context.requested()).toEqual([]);
    await context.startsNothing();
  });

  it.each(["before", "during"])(
    "goes on with a file asked for %s its check when the pause comes",
    async (when) => {
      const context = await setUp(2);
      const { service } = context;
      if (when === "before") await service.request("a");
      service.lookAgain();
      const other = await context.started(2);
      const [check] = context.detector.started;
      if (when === "during") await service.request("a");
      expect(context.checked()).toEqual(["a", "b"]);

      await service.pause();

      expect(other.stop.signal.aborted).toBe(true);
      expect(check.stop.signal.aborted).toBe(false);
      check.resolve(FOUND);
      await context.left("a", { state: "checked" });
      await context.left("b", { state: "unchecked", tries: 0 });
      await context.startsNothing();
    },
  );

  it("starts a file over that is asked for as the pause stops it", async () => {
    const context = await setUp();
    const { service } = context;
    service.lookAgain();
    await context.started(1);

    await Promise.all([service.pause(), service.request("a")]);

    // Either order is right: it goes on, or starts over at once.
    await vi.waitFor(async () => {
      const check = context.detector.started.at(-1);
      expect(check?.stop.signal.aborted).toBe(false);
      expect((await service.read("a"))?.request).toBe("checking");
    });
    context.detector.started.at(-1)?.resolve(FOUND);
    await context.left("a", { state: "checked" });
    await context.startsNothing();
  });

  it("still waits for a catalog scan to end", async () => {
    const context = await setUp();
    const { service, scan, detector } = context;
    await service.pause();
    scan.running = true;
    await service.request("d");
    await flushMicrotasks(50);
    expect(detector.started).toEqual([]);

    scan.running = false;
    service.lookAgain();
    await context.started(1);
    expect(context.checked()).toEqual(["d"]);
  });

  it.each([
    ["a media root rests", false, REST_MS],
    ["its file is missing", true, HOUR],
  ])("checks it once it can be when %s", async (_, isRootListed, delay) => {
    const context = await setUp();
    const { service, detector, timers, clock } = context;
    const { stamp } = detector;
    await service.pause();
    detector.stamp = GONE;
    detector.isRootListed = isRootListed;
    await service.request("d");
    await vi.waitFor(() => expect(timers.delays).toEqual([delay]));
    await context.left("d", { state: "unchecked", tries: 0 });

    detector.stamp = stamp;
    detector.isRootListed = true;
    clock.advance(delay);
    timers.fire(delay);

    (await context.started(1)).resolve(FOUND);
    await context.left("d", { state: "checked" });
    expect(context.checked()).toEqual(["d"]);
  });

  it("goes on with it after a restart", async () => {
    const context = await setUp();
    const { service } = context;
    await service.pause();
    await service.request("d");
    await context.started(1);
    await service.shutdown();

    const detector = new ControlledBreakDetector();
    const next = context.boot(detector);
    await next.load();
    next.lookAgain();
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    expect(detector.started[0]?.path).toBe("/media/movies/d.mkv");
    detector.started[0]?.resolve(FOUND);
    await vi.waitFor(async () =>
      expect((await next.read("d"))?.state).toBe("checked"),
    );
    await flushMicrotasks(50);
    expect(detector.started).toHaveLength(1);
    await next.shutdown();
  });
});

describe("BreakScanService, moving a waiting file to the front", () => {
  it("puts it before the rest, the last one moved first", async () => {
    const context = await setUp();
    const { service, clock } = context;
    await context.addToChannel("c");
    service.lookAgain();
    await context.started(1);
    await context.requestInBulk(["d"]);

    for (const id of ["d", "c"]) {
      clock.advance(1);
      await expect(service.checkNext(id)).resolves.toBe("requested");
    }
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "c", "d", "b"]);
    expect(await context.requested()).toEqual([]);
  });

  it("leaves a file to check at once before it, whichever was asked for last", async () => {
    const context = await setUp();
    const { service, clock } = context;
    service.lookAgain();
    await context.started(1);
    await service.request("d");
    clock.advance(1);
    await service.checkNext("b");
    clock.advance(1);
    await service.request("c");
    clock.advance(1);
    // Already before all it could be moved ahead of, so it keeps its place.
    await expect(service.checkNext("d")).resolves.toBe("requested");

    await context.checkAll();
    expect(context.checked()).toEqual(["a", "d", "c", "b"]);
  });

  it("does not run while paused, and goes first on resume", async () => {
    const context = await setUp();
    const { service } = context;
    await service.pause();
    await service.checkNext("b");
    await expect(service.read("b")).resolves.toMatchObject({
      request: "waiting",
    });
    await context.startsNothing();

    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["b", "a"]);
  });

  it("runs while paused once it is also asked for", async () => {
    const context = await setUp();
    const { service } = context;
    await service.pause();
    await service.checkNext("b");
    await service.request("b");
    (await context.started(1)).resolve(FOUND);
    await context.left("b", { state: "checked" });
    await context.startsNothing();
  });

  it("is stopped by a pause, keeping its place", async () => {
    const context = await setUp();
    const { service } = context;
    await service.checkNext("b");
    await context.started(1);

    await service.pause();
    await context.left("b", { state: "unchecked", tries: 0 });
    expect(await context.requested()).toEqual(["b"]);

    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["b", "b", "a"]);
  });

  it("gives a failed file no try back and leaves it its hour", async () => {
    const context = await setUp();
    const { service } = context;
    await context.setItem("b", { status: "missing" });
    service.lookAgain();
    (await context.started(1)).reject(failure());
    await context.left("a", { state: "failed", tries: 1 });

    await expect(service.checkNext("a")).resolves.toBe("requested");
    await context.startsNothing();
    await context.passAnHour();
    (await context.started(2)).reject(failure());
    await context.left("a", { state: "failed", tries: 2 });
    expect(await context.requested()).toEqual([]);
  });

  it.each([
    ["moved to the front", "checkNext"],
    ["checked at once", "request"],
  ] as const)(
    "says a failed file to be %s waits only once its retry is due, paused or not",
    async (_, ask) => {
      const context = await setUp();
      const { service, clock, scan } = context;
      await context.setItem("b", { status: "missing" });
      const request = async () => (await service.read("a"))?.request;
      if (ask === "request") await service.request("a");
      else service.lookAgain();
      (await context.started(1)).reject(failure());
      await context.left("a", { state: "failed", tries: 1 });
      if (ask === "checkNext") await service.checkNext("a");
      // Nothing starts, so only the time and the pause change what is said.
      scan.running = true;

      clock.advance(HOUR - 1);
      expect(await request()).toBeNull();
      await service.pause();
      expect(await request()).toBeNull();
      clock.advance(1);
      expect(await request()).toBe("waiting");
      await service.resume();
      expect(await request()).toBe("waiting");

      scan.running = false;
      service.lookAgain();
      await context.started(2);
      expect(await request()).toBe("checking");
    },
  );

  it("forgets the move of a file that is back at the version that failed twice", async () => {
    const context = await setUp();
    const { service, setItem } = context;
    await setItem("b", { status: "missing" });
    service.lookAgain();
    (await context.started(1)).reject(failure());
    await context.left("a", { state: "failed", tries: 1 });
    await context.passAnHour();
    (await context.started(2)).reject(failure());
    await context.left("a", { state: "failed", tries: 2 });
    await service.pause();
    await setItem("a", { probed_file_size: 900 });
    await expect(service.checkNext("a")).resolves.toBe("requested");

    await setItem("a", { probed_file_size: STAMP.probed_file_size });
    await expect(service.read("a")).resolves.toMatchObject({ request: null });
    await expect(service.checkNext("a")).resolves.toBe("not_waiting");
    expect(await context.requested()).toEqual(["a"]);

    await service.resume();
    await vi.waitFor(async () => expect(await context.requested()).toEqual([]));
    await context.startsNothing();
    expect(await context.scanRows()).toMatchObject([
      { state: "failed", tries: 2 },
    ]);
  });

  it("refuses a file no check is due of, storing nothing", async () => {
    const context = await setUp();
    const { service, setItem } = context;
    await context.setItem("b", { status: "missing" });
    await context.addToChannel("c");
    await context.readChapters("c", TWO_MARKS);
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await context.left("a", { state: "checked" });

    await expect(service.checkNext("a")).resolves.toBe("not_waiting");
    await expect(service.checkNext("c")).resolves.toBe("not_waiting");
    // No channel plays it, so nothing would ever check it unasked.
    await expect(service.checkNext("d")).resolves.toBe("not_waiting");
    await expect(service.checkNext("b")).resolves.toBe("unavailable");
    await expect(service.checkNext("unknown")).resolves.toBe("not_found");
    expect(await context.requested()).toEqual([]);

    // A new version of a checked file is due one.
    await setItem("a", { probed_file_size: 900 });
    await expect(service.checkNext("a")).resolves.toBe("requested");
  });

  it("refuses a file on a disabled media root, unless it was asked for", async () => {
    const context = await setUp();
    const { service, db } = context;
    await service.pause();
    await context.requestInBulk(["b"]);
    await db.updateTable("media_roots").set({ enabled: 0 }).execute();

    await expect(service.checkNext("a")).resolves.toBe("not_waiting");
    await expect(service.checkNext("b")).resolves.toBe("requested");
  });

  it("does not put a file that is then checked at once before earlier ones", async () => {
    const context = await setUp();
    const { service, scan, clock } = context;
    scan.running = true;
    await service.checkNext("b");
    clock.advance(1);
    await service.request("c");
    clock.advance(1);
    await service.request("b");
    clock.advance(1);
    // One asked for this way before keeps its place.
    await service.request("c");

    scan.running = false;
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["c", "b", "a"]);
  });
});

describe("BreakScanService, asked for a file whose own marks are enough", () => {
  /** Starts the setup where "b" has such marks, which no scan has read. */
  async function setUpMarks() {
    const context = await setUp();
    context.detector.chapters.set("/media/movies/b.mkv", TWO_MARKS);
    /** How often the chapters of "b" were read. */
    const reads = () =>
      context.detector.chapterReads.filter((path) => path.endsWith("/b.mkv"))
        .length;
    return { ...context, reads };
  }

  it("reads them once after a move to the front, and forgets the move", async () => {
    const context = await setUpMarks();
    const { service } = context;
    await expect(service.checkNext("b")).resolves.toBe("requested");

    await context.checkAll();
    expect(context.checked()).toEqual(["a"]);
    expect(context.reads()).toBe(1);
    expect(await context.requested()).toEqual([]);
    await context.startsNothing();
    expect(context.reads()).toBe(1);
  });

  it("does not decode it when moved to the front while they are read", async () => {
    const context = await setUpMarks();
    const { service, breaks } = context;
    const barrier = createBarrier();
    const saveChapters = breaks.saveChapters.bind(breaks);
    vi.spyOn(breaks, "saveChapters").mockImplementation(async (...given) => {
      if (given[0] === "b") await barrier.wait();
      return saveChapters(...given);
    });
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await barrier.reached;
    await expect(service.checkNext("b")).resolves.toBe("requested");
    barrier.release();

    await vi.waitFor(async () => expect(await context.requested()).toEqual([]));
    await context.startsNothing();
    expect(context.checked()).toEqual(["a"]);
  });

  it("forgets the move when the server restarts just after they were stored", async () => {
    const context = await setUpMarks();
    const { service, breaks } = context;
    const barrier = createBarrier();
    const saveChapters = breaks.saveChapters.bind(breaks);
    vi.spyOn(breaks, "saveChapters").mockImplementationOnce(
      async (...given) => {
        const isEnough = await saveChapters(...given);
        await barrier.wait();
        return isEnough;
      },
    );
    await service.checkNext("b");
    await barrier.reached;
    const isShutDown = service.shutdown();
    barrier.release();
    await isShutDown;
    expect(await context.requested()).toEqual(["b"]);

    const detector = new ControlledBreakDetector();
    const next = context.boot(detector);
    await next.load();
    next.lookAgain();
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    expect(detector.started[0]?.path).toBe("/media/movies/a.mkv");
    expect(detector.chapterReads).toEqual(["/media/movies/a.mkv"]);
    expect(await context.requested()).toEqual([]);
    await next.shutdown();
  });

  it.each(["before", "after", "while they are read for"])(
    "decodes it when checked at once %s a move to the front",
    async (when) => {
      const context = await setUpMarks();
      const { service, breaks } = context;
      if (when === "while they are read for") {
        const barrier = createBarrier();
        const saveChapters = breaks.saveChapters.bind(breaks);
        vi.spyOn(breaks, "saveChapters").mockImplementationOnce(
          async (...given) => {
            await barrier.wait();
            return saveChapters(...given);
          },
        );
        await service.checkNext("b");
        await barrier.reached;
        await service.request("b");
        barrier.release();
      } else {
        // Held, so that both are stored before its turn comes.
        context.scan.running = true;
        if (when === "before") await service.request("b");
        await service.checkNext("b");
        if (when === "after") await service.request("b");
        context.scan.running = false;
        service.lookAgain();
      }

      await context.checkAll();
      expect(context.checked()).toEqual(["b", "a"]);
      expect(await context.requested()).toEqual([]);
    },
  );

  it("stops waiting once a catalog scan reads them, and ends at its turn", async () => {
    const context = await setUpMarks();
    const { service } = context;
    await service.pause();
    await service.checkNext("b");
    await context.readChapters("b", TWO_MARKS);
    service.lookAgain();

    await expect(service.read("b")).resolves.toMatchObject({ request: null });
    await expect(service.checkNext("b")).resolves.toBe("not_waiting");
    expect(await context.requested()).toEqual(["b"]);

    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["a"]);
    expect(await context.requested()).toEqual([]);
    expect(await context.scanRows()).toMatchObject([{ media_item_id: "a" }]);
  });

  it("keeps waiting when it was asked for outright", async () => {
    const context = await setUpMarks();
    const { service, scan } = context;
    await context.readChapters("b", TWO_MARKS);
    scan.running = true;
    await service.request("b");
    await expect(service.read("b")).resolves.toMatchObject({
      request: "waiting",
    });

    scan.running = false;
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["b", "a"]);
  });

  it("decodes one that a request for many includes, also once moved", async () => {
    const context = await setUpMarks();
    const { service } = context;
    await context.readChapters("d", TWO_MARKS);
    await service.pause();
    await context.requestInBulk(["d"]);
    await expect(service.checkNext("d")).resolves.toBe("requested");

    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["d", "a"]);
  });

  it("keeps a check at once that is stored as the move ends", async () => {
    const context = await setUpMarks();
    const { service, db, scan } = context;
    await context.readChapters("b", TWO_MARKS);
    scan.running = true;
    await service.request("b");

    // What was read of the request before that says it was only moved.
    const unchecked = {
      state: null,
      tries: null,
      finished_at: null,
      checked_file_size: null,
      checked_file_modified_at: null,
      probed_file_size: null,
      probed_file_modified_at: null,
      effective_clip_type: "show" as const,
    };
    await endNeedlessRequests(db, [
      { id: "b", includes_chapter_marks: 0, ...unchecked },
    ]);
    expect(await context.requested()).toEqual(["b"]);
  });

  it("passes over many such requests in steps, up to the first that waits", async () => {
    const context = await setUpMarks();
    const { service, breaks, db, clock } = context;
    const ids = Array.from({ length: 150 }, (_, index) => `many-${index}`);
    await insertTitledItems(db, ids);
    for (const id of ids) await context.readChapters(id, TWO_MARKS);
    await service.pause();
    await context.requestInBulk(ids, 0);
    clock.advance(1);
    await context.requestInBulk(["d"], 0);
    const findNext = vi.spyOn(breaks, "findNextRequested");

    await service.resume();
    (await context.started(1)).resolve(FOUND);
    expect(context.checked()).toEqual(["d"]);
    const answers = await Promise.all(
      findNext.mock.results.map(({ value }) => value as unknown),
    );
    expect(answers.filter((answer) => answer === "passed_over")).toHaveLength(
      2,
    );
    await context.checkAll();
    expect(await context.requested()).toEqual([]);
  });
});
