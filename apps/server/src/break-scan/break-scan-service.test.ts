import { BREAK_RULES_VERSION, BreakDetectionError } from "@krazitv/media";
import { sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import { removeFromCatalog } from "../catalog-removal/writes/remove-from-catalog.js";
import {
  FADE,
  FOUND,
  HOUR,
  MARK,
  MINUTE,
  setUpBreakScans,
  SILENCE_BY_MARK,
} from "../testing/break-scan-setup.js";
import {
  FIXTURE_TIME,
  itemFixture,
  rootFixture,
} from "../testing/catalog-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { createBarrier } from "../testing/test-barrier.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

/** Puts the new version on the disk between the end of a check and its saving. */
function replaceAsItIsSaved({
  breaks,
  detector,
}: Awaited<ReturnType<typeof setUpBreakScans>>) {
  const finish = breaks.finish.bind(breaks);
  return vi.spyOn(breaks, "finish").mockImplementation((...given) => {
    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    return finish(...given);
  });
}

describe("BreakScanService", () => {
  it("checks a requested file and stores what it found with the file's state", async () => {
    const context = await setUpBreakScans();
    const { service, clock } = context;
    await context.readChapters("a", []);

    await expect(service.request("a")).resolves.toBe("requested");
    const check = await context.started(1);
    expect(check).toMatchObject({
      path: "/media/movies/a.mkv",
      facts: {
        durationMs: itemFixture.duration_ms,
        hasAudio: true,
        isMovie: false,
      },
    });
    await expect(service.read("a")).resolves.toMatchObject({
      state: "unchecked",
      request: "checking",
      breakPoints: [],
    });
    clock.advance(20_000);
    check.resolve(FOUND);

    await expect(context.settled("a")).resolves.toEqual({
      state: "checked",
      finishedAt: FIXTURE_TIME + 20_000,
      failureReason: null,
      request: null,
      cannotUseFfmpeg: false,
      isAvailable: true,
      isOutOfReach: false,
      noBreaks: false,
      isEdited: false,
      isFileChanged: false,
      usesChapterMarks: false,
      isChecked: true,
      durationMs: 7_200_000,
      breakPoints: [
        { ...FADE, chapter: null, origin: "found", trust: "trusted" },
      ],
    });
    await expect(context.scanRows()).resolves.toEqual([
      {
        media_item_id: "a",
        state: "checked",
        probed_file_size: 700,
        probed_file_modified_at: 1_600,
        rules_version: BREAK_RULES_VERSION,
        loudness_lufs: -23.5,
        finished_at: FIXTURE_TIME + 20_000,
        took_ms: 19_000,
        tries: 0,
        failure_reason: null,
        no_breaks: 0,
        edited_file_size: null,
        edited_file_modified_at: null,
      },
    ]);
  });

  it("judges a file matched as a movie by the movie rules", async () => {
    const context = await setUpBreakScans();
    await context.db
      .insertInto("content_facts")
      .values({ media_item_id: "a", content_type: "movie", genres: "[]" })
      .execute();

    await context.service.request("a");
    const check = await context.started(1);
    expect(check.facts.isMovie).toBe(true);
    // Past a show's ignored start, but not past a movie's.
    const early = { ...FADE, instantMs: 10 * MINUTE };
    check.resolve({ ...FOUND, candidates: [early, FADE] });

    expect((await context.settled("a"))?.breakPoints).toMatchObject([
      { instantMs: FADE.instantMs, trust: "trusted" },
    ]);
  });

  it("stores silence alone only near a chapter mark", async () => {
    const context = await setUpBreakScans();
    await context.readChapters("a", [MARK]);

    await context.service.request("a");
    (await context.started(1)).resolve(FOUND);

    expect((await context.settled("a"))?.breakPoints).toEqual([
      { ...FADE, chapter: null, origin: "found", trust: "trusted" },
      {
        ...SILENCE_BY_MARK,
        instantMs: MARK.startMs,
        chapter: MARK,
        origin: "chapter",
        trust: "trusted",
      },
    ]);
    await expect(context.candidates()).resolves.toEqual([
      { media_item_id: "a", instant_ms: FADE.instantMs },
      { media_item_id: "a", instant_ms: SILENCE_BY_MARK.instantMs },
    ]);
  });

  it("stores every silence of a file a scan marked unread again during its check", async () => {
    const context = await setUpBreakScans();

    await context.service.request("a");
    const check = await context.started(1);
    // As a scan does that resumes from a result saved before chapters were read.
    await context.db
      .updateTable("media_items")
      .set({ chapters_version: null })
      .execute();
    check.resolve(FOUND);
    await context.settled("a");

    await expect(context.candidates()).resolves.toEqual(
      FOUND.candidates.map(({ instantMs }) => ({
        media_item_id: "a",
        instant_ms: instantMs,
      })),
    );
  });

  it("replaces the earlier candidates only when a new check succeeds", async () => {
    const context = await setUpBreakScans();
    const { service } = context;
    const later = { ...FADE, instantMs: 50 * MINUTE };
    await service.request("a");
    (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
    await context.settled("a");

    await service.request("a");
    const failing = await context.started(2);
    expect((await service.read("a"))?.breakPoints).toMatchObject([FADE]);
    failing.reject(new BreakDetectionError("FFmpeg exited with code 1"));
    await expect(context.settled("a")).resolves.toMatchObject({
      state: "failed",
      failureReason: "FFmpeg exited with code 1",
      breakPoints: [FADE],
    });
    await expect(context.scanRows()).resolves.toMatchObject([
      { rules_version: BREAK_RULES_VERSION, loudness_lufs: -23.5 },
    ]);

    await service.request("a");
    (await context.started(3)).resolve({ ...FOUND, candidates: [later] });
    const checked = await context.settled("a");
    expect(checked).toMatchObject({ state: "checked", failureReason: null });
    expect(checked?.breakPoints).toHaveLength(1);
    expect(checked?.breakPoints).toMatchObject([later]);
  });

  it("writes nothing of a check whose saving fails, and tries it again later", async () => {
    const context = await setUpBreakScans();
    const { db, service } = context;
    await service.request("a");
    (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
    await context.settled("a");
    // Breaks the last write of the save, after the candidates were replaced.
    await sql`create trigger refuse_scans before update of finished_at on media_break_scans
      begin select raise(abort, 'disk trouble'); end`.execute(db);

    await service.request("a");
    (await context.started(2)).resolve({ ...FOUND, candidates: [] });
    await vi.waitFor(() =>
      expect(context.log.lines).toMatchObject([{ level: "error" }]),
    );
    await expect(service.read("a")).resolves.toMatchObject({
      state: "checked",
      request: "waiting",
      breakPoints: [FADE],
    });

    await sql`drop trigger refuse_scans`.execute(db);
    service.lookAgain();
    (await context.started(3)).resolve({ ...FOUND, candidates: [] });
    expect((await context.settled("a"))?.breakPoints).toEqual([]);
  });

  it("goes on to the next file after a failure, one file at a time in the order asked", async () => {
    const context = await setUpBreakScans();
    const { service, clock } = context;
    await service.request("b");
    clock.advance(1);
    await service.request("a");

    const first = await context.started(1);
    expect(first.path).toBe("/media/movies/b.mkv");
    await expect(service.read("a")).resolves.toMatchObject({
      request: "waiting",
    });
    first.reject(new TypeError("a bug"));

    const second = await context.started(2);
    expect(second.path).toBe("/media/movies/a.mkv");
    // An error not worded for the owner is never shown to them.
    await expect(service.read("b")).resolves.toMatchObject({
      state: "failed",
      failureReason: "The check failed unexpectedly; see the server log",
    });
  });

  it("records a check cut short with no shutdown as failed, instead of repeating it", async () => {
    const context = await setUpBreakScans();
    await context.service.request("a");
    // As a decode does whose output runs past its limit.
    (await context.started(1)).stop.abort();

    await expect(context.settled("a")).resolves.toMatchObject({
      state: "failed",
      failureReason: "The check was cut short",
    });
    expect(context.detector.started).toHaveLength(1);
  });

  it("starts a check asked for during a catalog scan only once the scan ends", async () => {
    const context = await setUpBreakScans();
    const { service, scan, detector } = context;
    scan.running = true;

    await service.request("a");
    service.lookAgain();
    await expect(service.read("a")).resolves.toMatchObject({
      request: "waiting",
    });
    expect(detector.started).toEqual([]);

    scan.running = false;
    service.lookAgain();
    await context.started(1);
  });

  it("starts no second file when a scan begins during the first", async () => {
    const context = await setUpBreakScans();
    const { service, scan, detector } = context;
    await service.request("a");
    await service.request("b");
    const first = await context.started(1);

    scan.running = true;
    first.resolve(FOUND);
    await context.settled("a");
    await expect(service.read("b")).resolves.toMatchObject({
      request: "waiting",
    });
    expect(detector.started).toHaveLength(1);
  });

  it("writes nothing for a check that shutdown stopped, and starts it over at the next boot", async () => {
    const context = await setUpBreakScans();
    const { service } = context;
    await service.request("a");
    const check = await context.started(1);

    await service.shutdown();

    expect(check.stop.signal.aborted).toBe(true);
    await expect(context.scanRows()).resolves.toMatchObject([
      { state: "unchecked", tries: 0, finished_at: null },
    ]);
    await expect(context.candidates()).resolves.toEqual([]);
    const detector = new ControlledBreakDetector();
    const nextBoot = context.boot(detector);
    nextBoot.lookAgain();
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    await nextBoot.shutdown();
  });

  it("saves nothing for an item removed from the catalog during its check", async () => {
    const context = await setUpBreakScans();
    const { service, db } = context;
    await service.request("a");
    await service.request("b");
    const check = await context.started(1);

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, FIXTURE_TIME),
    );
    check.resolve(FOUND);

    await context.started(2);
    // Only the check of "b" now under way has counted its try.
    await expect(context.scanRows()).resolves.toMatchObject([
      { media_item_id: "b", state: "unchecked", tries: 1 },
    ]);
    await expect(context.candidates()).resolves.toEqual([]);
    await expect(service.read("a")).resolves.toBeUndefined();
  });

  it("goes on to the next file when the one chosen is removed before its check starts", async () => {
    const context = await setUpBreakScans();
    const { service, db, breaks } = context;
    const startTry = breaks.startTry.bind(breaks);
    vi.spyOn(breaks, "startTry").mockImplementationOnce(async (...given) => {
      await runImmediateTransaction(db, (trx) =>
        removeFromCatalog(trx, { mediaItemIds: ["a"] }, FIXTURE_TIME),
      );
      return startTry(...given);
    });
    await service.request("a");
    await service.request("b");

    expect((await context.started(1)).path).toBe("/media/movies/b.mkv");
    expect(context.log.lines).toEqual([]);
  });

  it("checks a replaced file again when asked during its check, storing nothing of the mix", async () => {
    const context = await setUpBreakScans();
    const { service, detector } = context;
    await service.request("a");
    const old = await context.started(1);
    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    await expect(service.request("a")).resolves.toBe("requested");
    old.resolve(FOUND);

    const renewed = await context.started(2);
    await expect(context.scanRows()).resolves.toMatchObject([
      { state: "unchecked", tries: 1, finished_at: null },
    ]);
    await expect(context.candidates()).resolves.toEqual([]);
    renewed.resolve({ ...FOUND, candidates: [FADE] });
    await expect(context.settled("a")).resolves.toMatchObject({
      state: "checked",
      breakPoints: [FADE],
    });
    await expect(context.scanRows()).resolves.toMatchObject([
      { probed_file_size: 900, probed_file_modified_at: 2_600 },
    ]);
  });

  it.each([
    {
      how: "replaced",
      stamp: { fileSize: 700, fileModifiedAt: 2_600 },
      left: {
        state: "failed",
        failureReason: "The file changed since the last media scan",
        request: null,
      },
    },
    {
      how: "deleted",
      stamp: { fileSize: null, fileModifiedAt: null },
      left: { state: "checked", failureReason: null, request: "waiting" },
    },
  ])(
    "stores no result for a file $how on disk during its check, and moves on",
    async ({ stamp, left }) => {
      const context = await setUpBreakScans();
      const { service, detector } = context;
      await service.request("a");
      (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
      await context.settled("a");
      await service.request("a");
      const check = await context.started(2);
      // Stored without a look of its own, so only the running one can reach it.
      await context.breaks.request("b", FIXTURE_TIME, () => {});

      detector.stamp = stamp;
      check.resolve(FOUND);

      await vi.waitFor(async () =>
        expect(await service.read("a")).toMatchObject({
          ...left,
          breakPoints: [FADE],
        }),
      );
      await expect(context.candidates()).resolves.toHaveLength(1);
      // "b" has its turn; the fake disk says the same of it, so it may be gone.
      await vi.waitFor(async () =>
        expect(
          (await context.scanRows()).map((row) => row.media_item_id),
        ).toEqual(["a", "b"]),
      );
    },
  );

  it("leaves nothing waiting after a refused request", async () => {
    const context = await setUpBreakScans();
    const { service, detector, db } = context;
    await service.request("a");
    const check = await context.started(1);
    // An accepted request would keep this from being stored as a failure.
    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "a")
      .execute();
    await expect(service.request("a")).resolves.toBe("unavailable");
    check.reject(new BreakDetectionError("No such file"));

    await expect(context.settled("a")).resolves.toMatchObject({
      state: "failed",
    });
  });

  it("keeps a result when a scan only learns the file's size and time during the check", async () => {
    const context = await setUpBreakScans();
    const { service, db } = context;
    const setStamp = (size: number | null, modifiedAt: number | null) =>
      db
        .updateTable("media_items")
        .set({ probed_file_size: size, probed_file_modified_at: modifiedAt })
        .where("id", "=", "a")
        .execute();
    await setStamp(null, null);
    await service.request("a");
    const check = await context.started(1);
    await setStamp(700, 1_600);
    check.resolve({ ...FOUND, candidates: [FADE] });

    await expect(context.settled("a")).resolves.toMatchObject({
      state: "checked",
      breakPoints: [FADE],
    });
  });

  it("stores no result when a scan learns another state than the check read", async () => {
    const context = await setUpBreakScans();
    const { service, db } = context;
    await db
      .updateTable("media_items")
      .set({ probed_file_size: null, probed_file_modified_at: null })
      .where("id", "=", "a")
      .execute();
    await service.request("a");
    const check = await context.started(1);
    await context.catalogNewVersion();
    const finish = replaceAsItIsSaved(context);
    check.resolve(FOUND);

    // The version now cataloged is still due the check that was asked for.
    await context.started(2);
    expect(finish).toHaveBeenCalledOnce();
    await expect(context.candidates()).resolves.toEqual([]);
    await expect(context.scanRows()).resolves.toMatchObject([
      { probed_file_size: 900, probed_file_modified_at: 2_600, tries: 1 },
    ]);
  });

  it("keeps a renewed request for a file that is gone, without repeating it", async () => {
    const context = await setUpBreakScans();
    const { service, detector } = context;
    await service.request("a");
    const check = await context.started(1);
    await service.request("a");
    detector.stamp = { fileSize: null, fileModifiedAt: null };
    const startTry = vi.spyOn(context.breaks, "startTry");
    check.reject(new BreakDetectionError("No such file"));

    await vi.waitFor(() => expect(context.timers.delays).toEqual([HOUR]));
    await flushMicrotasks(20);
    // Looked for once more, since the request may mean that it is back.
    expect(startTry).toHaveBeenCalledOnce();
    await expect(service.read("a")).resolves.toMatchObject({
      state: "unchecked",
      request: "waiting",
    });
    // Nothing is decoded once the file cannot be read.
    expect(detector.started).toHaveLength(1);
  });

  it("stores no result when a scan catalogs a new version during the check", async () => {
    const context = await setUpBreakScans();
    await context.service.request("a");
    const check = await context.started(1);
    // Replaced after the check, so only the catalog tells.
    await context.catalogNewVersion();
    replaceAsItIsSaved(context);
    check.resolve(FOUND);

    // The request is still due, for the new version.
    await context.started(2);
    await expect(context.candidates()).resolves.toEqual([]);
  });

  it.each([
    {
      name: "the length, its state then learned",
      before: { probed_file_size: null, probed_file_modified_at: null },
      after: {
        probed_file_size: 900,
        probed_file_modified_at: 2_600,
        duration_ms: 60 * MINUTE,
      },
    },
    {
      name: "the sound, its state then unreadable",
      before: { has_audio: 0 },
      after: {
        probed_file_size: null,
        probed_file_modified_at: null,
        has_audio: 1,
      },
    },
  ])(
    "stores no result measured with another file's facts: $name",
    async ({ before, after }) => {
      const context = await setUpBreakScans();
      const setItem = (values: typeof before | typeof after) =>
        context.db
          .updateTable("media_items")
          .set(values)
          .where("id", "=", "a")
          .execute();
      await setItem(before);
      await context.service.request("a");
      const check = await context.started(1);
      await setItem(after);
      const finish = replaceAsItIsSaved(context);
      check.resolve(FOUND);

      await vi.waitFor(() => expect(finish).toHaveBeenCalledOnce());
      await finish.mock.results[0]?.value;
      await expect(context.candidates()).resolves.toEqual([]);
      await expect(context.scanRows()).resolves.toMatchObject([
        { rules_version: null },
      ]);
    },
  );

  it("checks an unchanged file once when asked again during its check", async () => {
    const context = await setUpBreakScans();
    const { service } = context;
    await service.request("a");
    const check = await context.started(1);
    await service.request("a");
    check.resolve(FOUND);

    await expect(context.settled("a")).resolves.toMatchObject({
      state: "checked",
    });
    await service.shutdown();
    expect(context.detector.started).toHaveLength(1);
  });

  it.each([
    ["item", { mediaItemIds: ["a"] }],
    ["root", { mediaRootId: rootFixture.id }],
  ])("stops a check when its %s is removed", async (_, removed) => {
    const context = await setUpBreakScans();
    const { service, db } = context;
    await service.request("a");
    const check = await context.started(1);
    service.stopRemoved({ mediaItemIds: ["b"] });
    service.stopRemoved({ mediaRootId: "another-root" });
    expect(check.stop.signal.aborted).toBe(false);

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, removed, FIXTURE_TIME),
    );
    service.stopRemoved(removed);

    expect(check.stop.signal.aborted).toBe(true);
    await service.shutdown();
    await expect(context.scanRows()).resolves.toEqual([]);
    expect(context.log.lines).toEqual([]);
  });

  it("starts the next file as soon as the one under way is removed", async () => {
    const context = await setUpBreakScans();
    const { service, db } = context;
    await service.request("a");
    await context.started(1);
    await service.request("b");

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, FIXTURE_TIME),
    );
    service.stopRemoved({ mediaItemIds: ["a"] });

    expect((await context.started(2)).path).toBe("/media/movies/b.mkv");
  });

  it.each(["shutdown", "a catalog scan"])(
    "starts no check when %s begins while the next file is being found",
    async (cause) => {
      const context = await setUpBreakScans();
      const { service, breaks, scan, detector } = context;
      const barrier = createBarrier();
      const findNext = breaks.findNextRequested.bind(breaks);
      vi.spyOn(breaks, "findNextRequested").mockImplementation(async (ids) => {
        const target = await findNext(ids);
        await barrier.wait();
        return target;
      });
      await service.request("a");
      await barrier.reached;

      const stopped = cause === "shutdown" ? service.shutdown() : undefined;
      if (stopped === undefined) scan.running = true;
      barrier.release();
      await flushMicrotasks(20);

      expect(detector.started).toEqual([]);
      await stopped;
      await expect(service.read("a")).resolves.toMatchObject({
        state: "unchecked",
        request: "waiting",
      });
    },
  );

  it("keeps the request of a check that fails as shutdown begins", async () => {
    const context = await setUpBreakScans();
    const { service } = context;
    await service.request("a");
    (await context.started(1)).reject(new BreakDetectionError("Interrupted"));

    await service.shutdown();

    await expect(context.scanRows()).resolves.toMatchObject([
      { state: "unchecked", tries: 0, finished_at: null },
    ]);
    await expect(service.read("a")).resolves.toMatchObject({
      request: "waiting",
    });
  });

  it("keeps a request waiting while its file is missing, without holding up others", async () => {
    const context = await setUpBreakScans();
    const { service, db, scan } = context;
    scan.running = true;
    await service.request("a");
    await service.request("b");
    const setStatus = (status: "missing" | "available") =>
      db
        .updateTable("media_items")
        .set({ status })
        .where("id", "=", "a")
        .execute();
    await setStatus("missing");
    scan.running = false;

    service.lookAgain();
    const first = await context.started(1);
    expect(first.path).toBe("/media/movies/b.mkv");
    first.resolve(FOUND);
    await context.settled("b");

    await setStatus("available");
    service.lookAgain();
    expect((await context.started(2)).path).toBe("/media/movies/a.mkv");
  });

  it("judges evidence that older rules gathered by today's rules, without a check", async () => {
    const context = await setUpBreakScans();
    const { service, db } = context;
    await service.request("a");
    (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
    await context.settled("a");
    await db
      .updateTable("media_break_scans")
      .set({ rules_version: BREAK_RULES_VERSION - 1 })
      .execute();

    expect((await service.read("a"))?.breakPoints).toMatchObject([
      { ...FADE, trust: "trusted" },
    ]);
    service.lookAgain();
    await service.shutdown();
    expect(context.detector.started).toHaveLength(1);
    // Reading never rewrites which rules gathered the evidence.
    await expect(context.scanRows()).resolves.toMatchObject([
      { rules_version: BREAK_RULES_VERSION - 1 },
    ]);
  });
});
