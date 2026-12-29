import { BreakDetectionError } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setUpBreakScanChannel } from "../testing/break-scan-channel-setup.js";
import { FADE, FOUND, HOUR, MINUTE } from "../testing/break-scan-setup.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const REST_MS = 10 * MINUTE;
const GONE = { fileSize: null, fileModifiedAt: null };
const failure = () => new BreakDetectionError("FFmpeg exited with code 1");

/** Starts the channel setup, where kraziTV checks "a" and then "b" unasked. */
async function setUp(maxRunning = 1) {
  const context = await setUpBreakScanChannel(maxRunning);
  const { service, detector, breaks, clock, timers, db } = context;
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
  /** Lets the hour pass and the timer the idle service set go off. */
  const passAnHour = async () => {
    await vi.waitFor(() => expect(timers.delays).toContain(HOUR));
    clock.advance(HOUR);
    timers.fire(HOUR);
  };
  /** Stores a request that waits for a resume, as one for many files does. */
  const requestInBulk = (ids: string[]) =>
    db
      .insertInto("media_break_requests")
      .values(
        ids.map((id) => ({
          media_item_id: id,
          goes_first: 0,
          runs_while_paused: 0,
          requested_at: clock.now(),
        })),
      )
      .execute();
  const requested = async () =>
    (await db.selectFrom("media_break_requests").selectAll().execute()).map(
      (row) => row.media_item_id,
    );
  return {
    ...context,
    left,
    startsNothing,
    passAnHour,
    requestInBulk,
    requested,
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

  it("refuses a file no check is due of, storing nothing", async () => {
    const context = await setUp();
    const { service, setItem } = context;
    await context.setItem("b", { status: "missing" });
    await context.readChapters("c", [
      { startMs: 40 * MINUTE, title: "Act Two" },
      { startMs: 80 * MINUTE, title: "Act Three" },
    ]);
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await context.left("a", { state: "checked" });

    await expect(service.checkNext("a")).resolves.toBe("not_waiting");
    await expect(service.checkNext("c")).resolves.toBe("not_waiting");
    await expect(service.checkNext("b")).resolves.toBe("unavailable");
    await expect(service.checkNext("unknown")).resolves.toBe("not_found");
    expect(await context.requested()).toEqual([]);

    // A new version of a checked file is due one.
    await setItem("a", { probed_file_size: 900 });
    await expect(service.checkNext("a")).resolves.toBe("requested");
  });
});
