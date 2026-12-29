import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { BreakDetectionError, type FileState } from "@krazitv/media";
import { sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LONGEST_TIMER_MS } from "../runtime/longest-timer.js";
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
  MINUTE,
  REST_MS,
  TWO_MARKS,
} from "../testing/break-scan-setup.js";
import {
  animeRootFixture,
  itemFixture,
  itemFixtureAt,
} from "../testing/catalog-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const ANSWER_LIMIT_MS = MINUTE;
const STOP_GRACE_MS = 15_000;
const CHECK_LIMIT_MS = (itemFixture.duration_ms ?? 0) + 10 * MINUTE;

/** Starts the channel setup with "a" as the only file its channel plays. */
async function setUp(maxRunning = 1) {
  const context = await setUpBreakScanChannel(maxRunning);
  await context.db
    .deleteFrom("media_collection_items")
    .where("media_item_id", "=", "b")
    .execute();
  const { service, clock, db, detector, passAnHour } = context;
  /** Waits until a check of "a" ended with these tries counted and the service is idle. */
  const ended = async (row: object) => {
    await vi.waitFor(async () =>
      expect(
        await db
          .selectFrom("media_break_scans")
          .selectAll()
          .where("media_item_id", "=", "a")
          .executeTakeFirst(),
      ).toMatchObject(row),
    );
    await vi.waitFor(async () =>
      expect((await service.read("a"))?.request).not.toBe("checking"),
    );
  };
  /** Fails both tries of "a"; the count is of checks started before. */
  const failTwice = async (startedBefore = 0) => {
    (await context.started(startedBefore + 1)).reject(failure());
    await ended({ state: "failed", tries: 1 });
    await passAnHour();
    (await context.started(startedBefore + 2)).reject(failure());
    await ended({ state: "failed", tries: 2 });
  };
  /** Asks for another look, long after, and expects it to start nothing. */
  const startsNothing = async () => {
    const before = detector.started.length;
    clock.advance(24 * HOUR);
    const findLeft = vi.spyOn(context.breaks, "findFilesLeft");
    service.lookAgain();
    await vi.waitFor(() => expect(findLeft).toHaveBeenCalled());
    await expect(findLeft.mock.results[0]?.value).resolves.toEqual([]);
    await flushMicrotasks(20);
    expect(detector.started).toHaveLength(before);
    findLeft.mockRestore();
  };
  return { ...context, ended, failTwice, startsNothing };
}

/** Catalogs "other" on a second media root. */
async function addOtherRoot({ db }: Awaited<ReturnType<typeof setUp>>) {
  await db.insertInto("media_roots").values(animeRootFixture).execute();
  await db
    .insertInto("media_items")
    .values(
      itemFixtureAt("other", "/media/anime/other.mkv", {
        ...STAMP,
        media_root_id: animeRootFixture.id,
      }),
    )
    .execute();
}

/** A drive that answers nothing until the test says so. */
function silentDrive(detector: ControlledBreakDetector) {
  const answers: (() => void)[] = [];
  const paths: string[] = [];
  /** Like `readFileState`, makes no call once stopped and waits out one made. */
  const readState = async (
    path: string,
    { signal }: { signal: AbortSignal },
  ): Promise<FileState> => {
    if (signal.aborted) {
      return {
        stamp: { fileSize: null, fileModifiedAt: null },
        changedAt: null,
      };
    }
    paths.push(path);
    await new Promise<void>((resolve) => answers.push(resolve));
    return detector.readState(path);
  };
  return {
    paths,
    readState,
    answer: () => answers.splice(0).forEach((answer) => answer()),
  };
}

describe("BreakScanService, retrying", () => {
  it.each(["kraziTV chose", "the owner asked for"])(
    "checks a failed file %s once more an hour later, with nothing else to wake it",
    async (who) => {
      const context = await setUp();
      const { service, clock, timers } = context;
      const id = who === "kraziTV chose" ? "a" : "d";
      // Enough marks to be skipped, unless the retry is still the owner's.
      if (id === "d") await context.readChapters("d", TWO_MARKS);
      if (id === "d") await context.setItem("a", { status: "missing" });
      if (id === "a") service.lookAgain();
      else await service.request("d");
      (await context.started(1)).reject(failure());
      await expect(context.settled(id)).resolves.toMatchObject({
        state: "failed",
        failureReason: "FFmpeg exited with code 1",
      });
      await vi.waitFor(() => expect(timers.delays).toEqual([HOUR]));

      clock.advance(HOUR - 1);
      service.lookAgain();
      await vi.waitFor(() => expect(timers.delays).toEqual([1]));
      expect(context.detector.started).toHaveLength(1);

      clock.advance(1);
      timers.fire(1);
      (await context.started(2)).resolve(FOUND);
      await vi.waitFor(async () =>
        expect(await context.scanRows()).toMatchObject([
          { media_item_id: id, state: "checked", tries: 0 },
        ]),
      );
      expect(context.checked()).toEqual([id, id]);
      await context.startsNothing();
    },
  );

  it("sets the retry's time again after a restart", async () => {
    const context = await setUp();
    const { service, clock, timers } = context;
    service.lookAgain();
    (await context.started(1)).reject(failure());
    await context.ended({ state: "failed", tries: 1 });
    await vi.waitFor(() => expect(timers.delays).toEqual([HOUR]));
    await service.shutdown();
    expect(timers.delays).toEqual([]);

    clock.advance(20 * MINUTE);
    const next = context.boot();
    next.lookAgain();
    await vi.waitFor(() => expect(timers.delays).toEqual([40 * MINUTE]));
    await next.shutdown();
  });

  it("leaves a file that failed twice alone until the owner tries again", async () => {
    const context = await setUp();
    const { service } = context;
    service.lookAgain();
    await context.failTwice();
    await context.startsNothing();

    await service.request("a");
    await vi.waitFor(async () =>
      expect((await service.read("a"))?.request).toBe("checking"),
    );
    // Both tries again, not just one.
    await context.failTwice(2);
    await context.startsNothing();
    await expect(
      context.db.selectFrom("media_break_requests").selectAll().execute(),
    ).resolves.toEqual([]);
  });

  it("counts no try for a look that finds another file than the cataloged", async () => {
    const context = await setUp();
    const { stamp } = context.detector;
    context.detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    context.service.lookAgain();
    await context.ended({ state: "failed", tries: 0 });
    expect(context.detector.started).toEqual([]);

    context.detector.stamp = stamp;
    await context.passAnHour();
    await context.failTwice();
  });

  it("gives a file that failed twice both tries again once it changes", async () => {
    const context = await setUp();
    const { service, detector } = context;
    service.lookAgain();
    await context.failTwice();

    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    service.lookAgain();

    await context.failTwice(2);
    await context.startsNothing();
  });

  it("keeps a try counted through a crash, and gives up after the second", async () => {
    const context = await setUp();
    await context.service.request("a");
    await context.started(1);
    await expect(context.scanRows()).resolves.toMatchObject([
      { state: "unchecked", tries: 1 },
    ]);

    // The first service never learns how its check ended, as in a crash.
    const second = new ControlledBreakDetector();
    context.boot(second).lookAgain();
    await vi.waitFor(() => expect(second.started).toHaveLength(1));
    await expect(context.scanRows()).resolves.toMatchObject([{ tries: 2 }]);

    const third = new ControlledBreakDetector();
    const last = context.boot(third);
    last.lookAgain();
    await vi.waitFor(async () =>
      expect(await last.read("a")).toMatchObject({
        state: "failed",
        failureReason: "kraziTV stopped during the last check of this file",
        request: null,
      }),
    );
    await last.shutdown();
    expect(third.started).toEqual([]);
  });

  it("counts no try for a check that a normal shutdown stopped", async () => {
    const context = await setUp();
    context.service.lookAgain();
    await context.started(1);
    await expect(context.scanRows()).resolves.toMatchObject([{ tries: 1 }]);

    await context.service.shutdown();

    await expect(context.scanRows()).resolves.toMatchObject([
      { state: "unchecked", tries: 0 },
    ]);
  });

  it("counts no try for a file whose own marks turn out to be enough", async () => {
    const context = await setUp();
    context.detector.chapters.set("/media/movies/a.mkv", TWO_MARKS);
    context.service.lookAgain();

    await vi.waitFor(async () =>
      expect(await context.service.read("a")).toMatchObject({
        usesChapterMarks: true,
        request: null,
      }),
    );
    await context.ended({ state: "unchecked", tries: 0 });
  });

  it("counts a check that takes too long for the file's length as a failure", async () => {
    const context = await setUp();
    context.service.lookAgain();
    const check = await context.started(1);

    context.timers.fire(CHECK_LIMIT_MS);

    expect(check.stop.signal.aborted).toBe(true);
    await context.ended({
      state: "failed",
      tries: 1,
      failure_reason: "Looking for breaks took too long",
    });
  });

  it("goes on to the next file when a stopped decode never ends", async () => {
    const context = await setUp();
    const { timers } = context;
    const detect = vi.fn(() => new Promise<undefined>(() => {}));
    const stuck = context.boot(
      Object.assign(new ControlledBreakDetector(), { detect }),
    );
    stuck.lookAgain();
    await vi.waitFor(() => expect(detect).toHaveBeenCalledOnce());

    timers.fire(CHECK_LIMIT_MS);
    timers.fire(STOP_GRACE_MS);

    await context.ended({ state: "failed", tries: 1 });
    await stuck.shutdown();
  });

  it.each(["during its check", "during its retry"])(
    "gives a file whose length a scan corrected %s another check",
    async (when) => {
      const context = await setUp();
      const { service, setItem } = context;
      service.lookAgain();
      let count = 1;
      if (when === "during its retry") {
        (await context.started(count++)).reject(failure());
        await context.ended({ state: "failed", tries: 1 });
        await context.passAnHour();
      }
      const check = await context.started(count++);
      // Its size and time never change, so only the length tells.
      await setItem("a", { duration_ms: HOUR });
      check.resolve(FOUND);
      await context.ended({ state: "failed" });

      await context.passAnHour();
      (await context.started(count)).resolve(FOUND);
      await context.ended({ state: "checked", tries: 0 });
    },
  );

  it("stops using what it found in an earlier file once the new one failed twice", async () => {
    const context = await setUp();
    const { service, detector } = context;
    await service.request("a");
    (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
    await context.ended({ state: "checked" });
    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    service.lookAgain();

    (await context.started(2)).reject(failure());
    await context.ended({ state: "failed", tries: 1 });
    expect((await service.read("a"))?.breakPoints).toMatchObject([FADE]);
    await context.passAnHour();
    (await context.started(3)).reject(failure());
    await context.ended({ state: "failed", tries: 2, loudness_lufs: null });

    expect((await service.read("a"))?.breakPoints).toEqual([]);
    // Asking again brings nothing of the old file back.
    await service.request("a");
    expect((await service.read("a"))?.breakPoints).toEqual([]);
  });

  it("stops using them too when the new file's retry ends in a crash", async () => {
    const context = await setUp();
    const { service, detector } = context;
    await service.request("a");
    (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
    await context.ended({ state: "checked" });
    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    service.lookAgain();
    (await context.started(2)).reject(failure());
    await context.ended({ state: "failed", tries: 1 });
    await context.passAnHour();
    await context.started(3);

    const rebooted = new ControlledBreakDetector();
    const next = context.boot(rebooted);
    next.lookAgain();

    await vi.waitFor(async () =>
      expect(await context.scanRows()).toMatchObject([
        {
          state: "failed",
          tries: 2,
          failure_reason: "kraziTV stopped during the last check of this file",
        },
      ]),
    );
    expect((await next.read("a"))?.breakPoints).toEqual([]);
    await next.shutdown();
    expect(rebooted.started).toEqual([]);
  });

  it("keeps what it found in an unchanged file that then failed twice", async () => {
    const context = await setUp();
    const { service } = context;
    await service.request("a");
    (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
    await context.ended({ state: "checked" });

    await service.request("a");
    await context.failTwice(1);

    expect((await service.read("a"))?.breakPoints).toMatchObject([FADE]);
  });
});

describe("BreakScanService, with a media root that cannot be read", () => {
  it.each([
    ["before", "is tried again after a rest"],
    ["during", "is tried again after a rest"],
    ["before", "is asked for again"],
  ])(
    "counts no try and keeps the request when the drive goes %s the check, until it %s",
    async (when, how) => {
      const context = await setUp();
      const { service, detector, timers } = context;
      const { stamp } = detector;
      const unplug = () => {
        detector.stamp = { fileSize: null, fileModifiedAt: null };
        detector.isRootListed = false;
      };
      if (when === "before") unplug();
      await service.request("a");
      if (when === "during") {
        const check = await context.started(1);
        unplug();
        check.reject(new BreakDetectionError("Input/output error"));
      }
      await vi.waitFor(() => expect(timers.delays).toContain(REST_MS));
      await context.ended({ state: "unchecked", tries: 0 });
      await expect(service.read("a")).resolves.toMatchObject({
        request: "waiting",
        failureReason: null,
      });
      expect(context.log.lines).toMatchObject([{ level: "warn" }]);

      detector.stamp = stamp;
      detector.isRootListed = true;
      if (how === "is asked for again") await service.request("a");
      else timers.fire(REST_MS);
      (await context.started(when === "during" ? 2 : 1)).resolve(FOUND);
      await expect(context.settled("a")).resolves.toMatchObject({
        state: "checked",
      });
      expect(timers.delays).toEqual([]);
    },
  );

  it("passes over a silent drive, never asking it twice at once, and checks other files", async () => {
    const context = await setUp(2);
    const { timers } = context;
    await addOtherRoot(context);
    const detector = new ControlledBreakDetector();
    const drive = silentDrive(detector);
    const service = context.boot(
      Object.assign(new ControlledBreakDetector(), {
        detect: detector.detect,
        readState: (path: string, options: { signal: AbortSignal }) =>
          path.startsWith("/media/anime")
            ? detector.readState(path)
            : drive.readState(path, options),
      }),
    );
    await service.request("a");
    await service.request("b");
    await service.request("other");
    await vi.waitFor(() => expect(drive.paths).toHaveLength(1));
    await vi.waitFor(async () =>
      expect(await context.scanRows()).toHaveLength(2),
    );
    await flushMicrotasks(20);
    // Both places wait for the drive, but only one file call does.
    expect(drive.paths).toHaveLength(1);

    timers.fire(ANSWER_LIMIT_MS);
    timers.fire(ANSWER_LIMIT_MS);
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    expect(detector.started[0]?.path).toBe("/media/anime/other.mkv");
    for (const id of ["a", "b"]) {
      await expect(service.read(id)).resolves.toMatchObject({
        state: "unchecked",
        request: "waiting",
      });
    }
    // Neither a look nor the end of its rest asks a drive that owes an answer.
    service.lookAgain();
    timers.fire(REST_MS);
    await flushMicrotasks(20);
    expect(drive.paths).toHaveLength(1);

    drive.answer();
    await vi.waitFor(() => expect(drive.paths).toHaveLength(2));
    drive.answer();
    await vi.waitFor(() => expect(detector.started).toHaveLength(2));
    await service.shutdown();
    await expect(context.scanRows()).resolves.toMatchObject([
      { tries: 0 },
      { tries: 0 },
      { tries: 0 },
    ]);
  });

  it("shuts down while a drive owes an answer", async () => {
    const context = await setUp();
    const detector = new ControlledBreakDetector();
    const drive = silentDrive(detector);
    const service = context.boot(
      Object.assign(detector, { readState: drive.readState }),
    );
    await service.request("a");
    await vi.waitFor(() => expect(drive.paths).toHaveLength(1));

    await service.shutdown();

    expect(context.timers.delays).toEqual([]);
    await expect(context.scanRows()).resolves.toMatchObject([{ tries: 0 }]);
  });

  it.each(["another media root", "the same media root"])(
    "checks the root's other files after a request on %s ended its rest",
    async (where) => {
      const context = await setUp();
      const { service, detector, timers } = context;
      await context.addToChannel("b");
      await addOtherRoot(context);
      const { stamp } = detector;
      detector.stamp = GONE;
      detector.isRootListed = false;
      service.lookAgain();
      await vi.waitFor(() => expect(timers.delays).toEqual([REST_MS]));

      detector.stamp = stamp;
      detector.isRootListed = true;
      const asked = where === "another media root" ? "other" : "d";
      await service.request(asked);

      await context.checkAll();
      expect(context.checked()).toEqual([asked, "a", "b"]);
    },
  );

  it("never passes over the files of a resting root one by one", async () => {
    const context = await setUp();
    const { service, detector, breaks, timers } = context;
    await context.addToChannel("b");
    await context.addToChannel("c");
    await addOtherRoot(context);
    await context.addToChannel("other");
    detector.stamps.set("/media/anime/other.mkv", detector.stamp);
    detector.stamp = GONE;
    const assertListed = () =>
      Promise.reject(new Error("Its entries are gone"));
    const findLeft = vi.spyOn(breaks, "findLeft");
    const next = context.boot(
      Object.assign(new ControlledBreakDetector(), {
        detect: detector.detect,
        readState: detector.readState,
        assertListed,
      }),
    );

    next.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await vi.waitFor(async () =>
      expect((await service.read("other"))?.state).toBe("checked"),
    );
    // Listed again meanwhile, as when a scan of another root ends.
    expect(context.checked()).toEqual(["other"]);
    expect(findLeft.mock.calls.map(([id]) => id)).toEqual(["a", "other"]);
    expect(timers.delays).toContain(REST_MS);
    await next.shutdown();
  });
});

describe("BreakScanService, with a file that was replaced", () => {
  it.each([
    ["the first check crashed", ["crash"]],
    ["both checks crashed", ["crash", "crash"]],
    ["the first failed and the retry crashed", ["failure", "crash"]],
    [
      "the first failed and a shutdown stopped the retry",
      ["failure", "shutdown"],
    ],
  ])("gives the new version both its tries after %s", async (_, ends) => {
    const context = await setUp();
    let { detector, service } = context;
    /** Waits for the check after the ones the current service had started. */
    const next = async (before: number) => {
      await vi.waitFor(() => expect(detector.started).toHaveLength(before + 1));
      return detector.started[before];
    };
    const fails = async (before: number, tries: number) => {
      (await next(before))?.reject(failure());
      await vi.waitFor(async () =>
        expect(await context.scanRows()).toMatchObject([
          { state: "failed", tries },
        ]),
      );
    };
    for (const end of ends) {
      service.lookAgain();
      if (end === "failure") {
        await fails(0, 1);
        await context.passAnHour();
        continue;
      }
      await next(detector.started.length === 0 ? 0 : 1);
      // A service left as it is stands for a crash.
      if (end === "shutdown") await service.shutdown();
      detector = new ControlledBreakDetector();
      service = context.boot(detector);
    }

    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    service.lookAgain();
    await fails(0, 1);
    await context.passAnHour();
    await fails(1, 2);
    await service.shutdown();
  });

  it.each(["had a check cut off", "was checked"])(
    "gives a new version that crashes up after two tries, when the old one %s",
    async (how) => {
      const context = await setUp();
      await context.service.request("a");
      const old = await context.started(1);
      if (how === "was checked") {
        old.resolve({ ...FOUND, candidates: [FADE] });
        await context.ended({ state: "checked" });
        // Its place is free, so left as it is it could take the new version's try.
        await context.service.shutdown();
      }
      await context.catalogNewVersion();
      const stamp = { fileSize: 900, fileModifiedAt: 2_600 };
      for (const tries of [1, 2]) {
        const crashing = new ControlledBreakDetector();
        crashing.stamp = stamp;
        context.boot(crashing).lookAgain();
        await vi.waitFor(() => expect(crashing.started).toHaveLength(1));
        await expect(context.scanRows()).resolves.toMatchObject([{ tries }]);
      }

      const last = new ControlledBreakDetector();
      last.stamp = stamp;
      const service = context.boot(last);
      service.lookAgain();
      await vi.waitFor(async () =>
        expect(await context.scanRows()).toMatchObject([
          { state: "failed", tries: 2, probed_file_size: 900 },
        ]),
      );
      await service.shutdown();
      expect(last.started).toEqual([]);
    },
  );

  it.each(["during", "after"])(
    "keeps the request of a file replaced during its retry and cataloged %s it",
    async (when) => {
      const context = await setUp();
      const { service, detector, clock, timers } = context;
      const catalogNewVersion = () =>
        context.setItem("d", {
          probed_file_size: 900,
          probed_file_modified_at: 2_600,
        });
      await context.setItem("a", { status: "missing" });
      await service.request("d");
      (await context.started(1)).reject(failure());
      await vi.waitFor(() => expect(timers.delays).toEqual([HOUR]));
      clock.advance(HOUR);
      timers.fire(HOUR);
      const retry = await context.started(2);
      detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
      if (when === "during") await catalogNewVersion();
      retry.resolve(FOUND);
      if (when === "after") {
        await expect(context.settled("d")).resolves.toMatchObject({
          state: "failed",
          failureReason: "The file changed since the last media scan",
        });
        // Nothing new to check until a scan catalogs it.
        clock.advance(2 * HOUR);
        service.lookAgain();
        await flushMicrotasks(20);
        expect(detector.started).toHaveLength(2);
        await catalogNewVersion();
        service.lookAgain();
      }

      const next = await context.started(3);
      await expect(context.scanRows()).resolves.toMatchObject([{ tries: 1 }]);
      next.resolve(FOUND);
      await expect(context.settled("d")).resolves.toMatchObject({
        state: "checked",
      });
    },
  );
});

describe("BreakScanService, with a file that is not on the disk", () => {
  it.each([
    ["before its check", "kraziTV chose"],
    ["before its check", "the owner asked for"],
    ["while its chapters are read", "kraziTV chose"],
    ["while it is decoded", "kraziTV chose"],
    ["while it is decoded", "the owner asked for"],
    ["during its retry", "kraziTV chose"],
  ])(
    "counts no try when it goes %s, and checks one %s once it is back, unchanged",
    async (when, who) => {
      const context = await setUp();
      const { detector, breaks, timers, clock } = context;
      let { service } = context;
      const { stamp } = detector;
      const goes = () => {
        detector.stamp = GONE;
      };
      if (when === "before its check") goes();
      if (when === "while its chapters are read") {
        const readChapters = vi
          .fn(async (): Promise<[]> => [])
          .mockImplementationOnce(async () => {
            goes();
            throw failure();
          });
        service = context.boot(Object.assign(detector, { readChapters }));
      }
      if (who === "kraziTV chose") service.lookAgain();
      else await service.request("a");
      if (when === "during its retry") {
        (await context.started(1)).reject(failure());
        await context.ended({ state: "failed", tries: 1 });
        await context.passAnHour();
      }
      if (when === "while it is decoded" || when === "during its retry") {
        const check = await context.started(detector.started.length + 1);
        goes();
        check.reject(new BreakDetectionError("No such file"));
      }
      const tries = when === "during its retry" ? 1 : 0;
      await vi.waitFor(() => expect(timers.delays).toEqual([HOUR]));
      await context.ended({ state: "unchecked", tries, failure_reason: null });

      // Away for hours, it is looked for once an hour and never counts a try.
      const started = detector.started.length;
      const startTry = vi.spyOn(breaks, "startTry");
      for (const looks of [1, 2, 3]) {
        clock.advance(HOUR);
        timers.fire(HOUR);
        await vi.waitFor(() => expect(startTry).toHaveBeenCalledTimes(looks));
        await vi.waitFor(() => expect(timers.delays).toEqual([HOUR]));
        await flushMicrotasks(20);
        expect(startTry).toHaveBeenCalledTimes(looks);
      }
      await context.ended({ state: "unchecked", tries });

      detector.stamp = stamp;
      clock.advance(HOUR);
      timers.fire(HOUR);
      (await context.started(started + 1)).resolve(FOUND);
      await context.ended({ state: "checked", tries: 0 });
      await vi.waitFor(() => expect(timers.delays).toEqual([]));
      await service.shutdown();
    },
  );

  it.each(["a scan ends", "the owner asks for it"])(
    "looks for it at once when %s",
    async (what) => {
      const context = await setUp();
      const { service, detector, timers } = context;
      const { stamp } = detector;
      detector.stamp = GONE;
      service.lookAgain();
      await vi.waitFor(() => expect(timers.delays).toEqual([HOUR]));

      detector.stamp = stamp;
      if (what === "a scan ends") service.lookAgain();
      else await service.request("a");

      (await context.started(1)).resolve(FOUND);
      await context.ended({ state: "checked" });
    },
  );

  it("looks for it again at once when a scan ended during its check", async () => {
    const context = await setUp();
    const { detector, timers } = context;
    const { stamp } = detector;
    const barrier = createBarrier();
    const assertListed = vi
      .fn(async () => {})
      .mockImplementationOnce(() => barrier.wait());
    const service = context.boot(Object.assign(detector, { assertListed }));
    detector.stamp = GONE;
    service.lookAgain();
    await barrier.reached;
    detector.stamp = stamp;
    service.lookAgain();
    barrier.release();

    (await context.started(1)).resolve(FOUND);
    await context.ended({ state: "checked" });
    expect(timers.delays).toEqual([]);
    await service.shutdown();
  });

  it("leaves it alone for its whole hour when another root's rest ends first", async () => {
    const context = await setUp();
    const { detector, timers } = context;
    const { stamp } = detector;
    await addOtherRoot(context);
    await context.addToChannel("other");
    let isOtherRootListed = false;
    const service = context.boot(
      Object.assign(detector, {
        assertListed: async (rootPath: string) => {
          if (rootPath === animeRootFixture.path && !isOtherRootListed) {
            throw new Error("Its entries are gone");
          }
        },
      }),
    );
    detector.stamp = GONE;
    service.lookAgain();
    await vi.waitFor(() => expect(timers.delays).toEqual([HOUR, REST_MS]));

    detector.stamp = stamp;
    isOtherRootListed = true;
    timers.fire(REST_MS);
    (await context.started(1)).resolve(FOUND);
    await vi.waitFor(async () =>
      expect((await service.read("other"))?.state).toBe("checked"),
    );
    await flushMicrotasks(20);
    expect(context.checked()).toEqual(["other"]);

    timers.fire(HOUR);
    await context.started(2);
    expect(context.checked()).toEqual(["other", "a"]);
    await service.shutdown();
  });

  it("goes on to the other files, and leaves no timer after a shutdown", async () => {
    const context = await setUp();
    const { service, detector } = context;
    await context.addToChannel("b");
    detector.stamps.set("/media/movies/a.mkv", GONE);
    service.lookAgain();
    expect((await context.started(1)).path).toBe("/media/movies/b.mkv");
    expect(context.timers.delays).toContain(HOUR);

    await service.shutdown();
    expect(context.timers.delays).toEqual([]);
  });
});

describe("BreakScanService, with a file that is there but cannot be read", () => {
  it.each(["before", "during"])(
    "counts a failure and says so when it cannot be read %s its check",
    async (when) => {
      const context = await setUp();
      const { service, detector, breaks } = context;
      const { stamp } = detector;
      detector.readError = Object.assign(new Error("permission denied"), {
        code: "EACCES",
      });
      const startTry = vi.spyOn(breaks, "startTry");
      if (when === "before") detector.stamp = GONE;
      await service.request("a");
      for (const tries of [1, 2]) {
        if (tries === 2) await context.passAnHour();
        if (when === "during") {
          const check = await context.started(tries);
          detector.stamp = GONE;
          check.resolve(FOUND);
        }
        await context.ended({
          state: "failed",
          tries,
          failure_reason: "The file could not be read",
        });
        if (when === "during") detector.stamp = stamp;
      }
      expect(startTry).toHaveBeenCalledTimes(2);
      expect(context.log.lines).toMatchObject([
        { level: "warn" },
        { level: "warn" },
      ]);
      await context.startsNothing();
    },
  );
});

describe("BreakScanService, with a database that cannot be written", () => {
  const cases = ["asked for", "chosen by itself"].flatMap((origin) =>
    // A try that fails late frees its place while the next file is looked for.
    [0, 2].flatMap((turns) => [
      { origin, turns, places: 1, tries: ["a"] },
      { origin, turns, places: 2, tries: turns === 0 ? ["a"] : ["a", "b"] },
    ]),
  );

  it.each(cases)(
    "tries $tries once until the next look: $origin, $places at once, failing after $turns turns",
    async ({ origin, turns, places, tries }) => {
      const context = await setUpBreakScanChannel(places);
      const { db, service, breaks, scan, log } = context;
      const all = ["a", "b", "c", "d"];
      await context.addToChannel("c");
      await context.addToChannel("d");
      scan.running = true;
      if (origin === "asked for") {
        for (const id of all) await service.request(id);
      }
      const tried: string[] = [];
      const startTry = breaks.startTry.bind(breaks);
      const spy = vi.spyOn(breaks, "startTry");
      spy.mockImplementation(async (target, now) => {
        tried.push(target.mediaItemId);
        for (let turn = 0; turn < turns; turn += 1) await yieldToEventLoop();
        return startTry(target, now);
      });
      /** Gives the service far more turns than starting every file would take. */
      const letItSpin = async () => {
        for (let turn = 0; turn < 200; turn += 1) await yieldToEventLoop();
      };

      await sql`pragma query_only = 1`.execute(db);
      scan.running = false;
      service.lookAgain();
      await letItSpin();
      expect(tried).toEqual(tries);
      expect(log.lines).toHaveLength(tries.length);
      service.lookAgain();
      await letItSpin();
      expect(tried).toEqual([...tries, ...tries]);

      await sql`pragma query_only = 0`.execute(db);
      service.lookAgain();
      await context.checkAll();
      expect(context.checked()).toEqual(all);
    },
  );
});

describe("BreakScanService, at the edges of its timers", () => {
  it("checks a requested file whose retry comes due while others are passed over first", async () => {
    const context = await setUp();
    const { service, breaks, clock, timers } = context;
    await context.setItem("a", { status: "missing" });
    await service.request("d");
    (await context.started(1)).reject(failure());
    await vi.waitFor(() => expect(timers.delays).toEqual([HOUR]));

    await context.setItem("a", { status: "available" });
    const barrier = createBarrier();
    const findLeft = breaks.findLeft.bind(breaks);
    vi.spyOn(breaks, "findLeft").mockImplementationOnce(async (...given) => {
      const target = await findLeft(...given);
      await barrier.wait();
      return target;
    });
    service.lookAgain();
    await barrier.reached;
    clock.advance(HOUR);
    barrier.release();

    await context.started(2);
    await context.checkAll();
    expect(context.checked()).toEqual(["d", "d", "a"]);
  });

  it("sets no timer longer than Node keeps", async () => {
    const context = await setUp();
    const { service, clock, timers } = context;
    await context.setItem("a", { duration_ms: 1_000 * 24 * HOUR });
    service.lookAgain();
    const check = await context.started(1);
    expect(timers.delays).toEqual([LONGEST_TIMER_MS]);

    // The check ends before a clock that ran far ahead is set right.
    clock.advance(1_000 * 24 * HOUR);
    check.reject(failure());
    await context.ended({ state: "failed", tries: 1 });
    clock.advance(-1_000 * 24 * HOUR);
    service.lookAgain();
    await vi.waitFor(() => expect(timers.delays).toEqual([LONGEST_TIMER_MS]));
  });
});
