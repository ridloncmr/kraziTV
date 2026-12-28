import { BreakDetectionError, type FileState } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  setUpBreakScanChannel,
  STAMP,
} from "../testing/break-scan-channel-setup.js";
import { FADE, FOUND, HOUR, MINUTE } from "../testing/break-scan-setup.js";
import {
  animeRootFixture,
  itemFixture,
  itemFixtureAt,
} from "../testing/catalog-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const ANSWER_LIMIT_MS = MINUTE;
const REST_MS = 10 * MINUTE;
const STOP_GRACE_MS = 15_000;
const CHECK_LIMIT_MS = (itemFixture.duration_ms ?? 0) + 10 * MINUTE;
const TWO_MARKS = [
  { startMs: 40 * MINUTE, title: "Act Two" },
  { startMs: 80 * MINUTE, title: "Act Three" },
];
const failure = () => new BreakDetectionError("FFmpeg exited with code 1");

/** Starts the channel setup with "a" as the only file its channel plays. */
async function setUp(maxRunning = 1) {
  const context = await setUpBreakScanChannel(maxRunning);
  await context.db
    .deleteFrom("media_collection_items")
    .where("media_item_id", "=", "b")
    .execute();
  const { service, timers, clock, db, detector } = context;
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
  /** Lets the hour pass and the timer the idle service set go off. */
  const passAnHour = async () => {
    await vi.waitFor(() => expect(timers.delays).toContain(HOUR));
    clock.advance(HOUR);
    timers.fire(HOUR);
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
  return { ...context, ended, passAnHour, failTwice, startsNothing };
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
    return detector.readState();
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
    await expect(service.read("a")).resolves.toMatchObject({
      request: "checking",
    });
    // Both tries again, not just one.
    await context.failTwice(2);
    await context.startsNothing();
    await expect(
      context.db.selectFrom("media_break_requests").selectAll().execute(),
    ).resolves.toEqual([]);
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
    const { db, timers } = context;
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
    const detector = new ControlledBreakDetector();
    const drive = silentDrive(detector);
    const service = context.boot(
      Object.assign(new ControlledBreakDetector(), {
        detect: detector.detect,
        readState: (path: string, options: { signal: AbortSignal }) =>
          path.startsWith("/media/anime")
            ? detector.readState()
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

  it("counts a failure on a root that can be read, though the file is gone", async () => {
    const context = await setUp();
    context.detector.stamp = { fileSize: null, fileModifiedAt: null };
    context.service.lookAgain();

    await context.ended({ state: "failed", tries: 1 });
  });
});
