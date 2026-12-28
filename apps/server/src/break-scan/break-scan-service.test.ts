import {
  BREAK_RULES_VERSION,
  BreakDetectionError,
  type BreakDetection,
} from "@krazitv/media";
import { sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import { removeFromCatalog } from "../catalog-removal/writes/remove-from-catalog.js";
import { CHAPTERS_VERSION } from "../media-items/persistence/media-chapters.js";
import {
  FIXTURE_TIME,
  itemFixture,
  rootFixture,
  titledItemFixture,
} from "../testing/catalog-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import { manualClock } from "../testing/manual-clock.js";
import { recordingLog } from "../testing/recording-log.js";
import { createBarrier } from "../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../testing/test-environment.js";
import { BreakScanService } from "./break-scan-service.js";
import { BreakScanRepository } from "./persistence/break-scan-repository.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const FADE = { instantMs: 20 * MINUTE, blackMs: 400, silenceMs: 900 };
const LONE_SILENCE = { instantMs: 30 * MINUTE, blackMs: 0, silenceMs: 700 };
const SILENCE_BY_MARK = {
  instantMs: 40 * MINUTE + 2_000,
  blackMs: 0,
  silenceMs: 500,
};
const MARK = { startMs: 40 * MINUTE, title: "Act Two" };
const FOUND: BreakDetection = {
  candidates: [FADE, LONE_SILENCE, SILENCE_BY_MARK],
  loudnessLufs: -23.5,
  tookMs: 19_000,
};

/** Seeds cataloged items "a" and "b", whose chapters no scan has read. */
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db
    .insertInto("media_items")
    .values(
      ["a", "b"].map((id) =>
        titledItemFixture(id, {
          probed_file_size: 700,
          probed_file_modified_at: 1_600,
        }),
      ),
    )
    .execute();
  const detector = new ControlledBreakDetector();
  const clock = manualClock(FIXTURE_TIME);
  const log = recordingLog();
  const scan = { running: false };
  const breaks = new BreakScanRepository(db);
  const service = new BreakScanService({
    breaks,
    detect: detector.detect,
    readState: detector.readState,
    isScanning: () => scan.running,
    now: clock.now,
    log,
  });
  /** Waits for the nth check of the test, counted from 1, to start. */
  const started = (count: number) =>
    vi.waitFor(() => {
      expect(detector.started).toHaveLength(count);
      return detector.started[count - 1];
    });
  /** Waits until an item has no check waiting or under way, and reads it. */
  const settled = (id: string) =>
    vi.waitFor(async () => {
      const breaks = await service.read(id);
      expect(breaks?.request).toBeNull();
      return breaks;
    });
  const readChapters = async (id: string, marks: (typeof MARK)[]) => {
    await db
      .updateTable("media_items")
      .set({ chapters_version: CHAPTERS_VERSION })
      .where("id", "=", id)
      .execute();
    for (const [position, { startMs, title }] of marks.entries()) {
      await db
        .insertInto("media_chapters")
        .values({ media_item_id: id, position, start_ms: startMs, title })
        .execute();
    }
  };
  /** Stands for a scan that catalogs a new version of "a", already on disk. */
  const catalogNewVersion = () =>
    db
      .updateTable("media_items")
      .set({ probed_file_size: 900, probed_file_modified_at: 2_600 })
      .where("id", "=", "a")
      .execute();
  const candidates = () =>
    db
      .selectFrom("media_break_candidates")
      .select(["media_item_id", "instant_ms"])
      .orderBy("media_item_id")
      .orderBy("position")
      .execute();
  const scanRows = () =>
    db.selectFrom("media_break_scans").selectAll().execute();
  return {
    db,
    detector,
    clock,
    log,
    scan,
    breaks,
    service,
    started,
    settled,
    readChapters,
    catalogNewVersion,
    candidates,
    scanRows,
  };
}

describe("BreakScanService", () => {
  it("checks a requested file and stores what it found with the file's state", async () => {
    const context = await setup();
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
      },
    ]);
  });

  it("judges a file matched as a movie by the movie rules", async () => {
    const context = await setup();
    await context.db
      .insertInto("content_facts")
      .values({ media_item_id: "a", content_type: "movie", genres: "[]" })
      .execute();

    await context.service.request("a");
    const check = await context.started(1);
    expect(check.facts.isMovie).toBe(true);
    check.resolve(FOUND);

    // Short black is trusted in a show but only possible in a movie.
    expect((await context.settled("a"))?.breakPoints).toMatchObject([
      { instantMs: FADE.instantMs, trust: "possible" },
    ]);
  });

  it("stores silence alone only near a chapter mark", async () => {
    const context = await setup();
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

  it("stores every silence of a file whose chapters were never read", async () => {
    const context = await setup();

    await context.service.request("a");
    (await context.started(1)).resolve(FOUND);
    await context.settled("a");

    await expect(context.candidates()).resolves.toEqual(
      FOUND.candidates.map(({ instantMs }) => ({
        media_item_id: "a",
        instant_ms: instantMs,
      })),
    );
  });

  it("replaces the earlier candidates only when a new check succeeds", async () => {
    const context = await setup();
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
    const context = await setup();
    const { db, service } = context;
    await service.request("a");
    (await context.started(1)).resolve({ ...FOUND, candidates: [FADE] });
    await context.settled("a");
    // Breaks the last write of the save, after the candidates were replaced.
    await sql`create trigger refuse_scans before update on media_break_scans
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
    const context = await setup();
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
    const context = await setup();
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
    const context = await setup();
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
    const context = await setup();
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
    const context = await setup();
    const { service, db } = context;
    await service.request("a");
    const check = await context.started(1);

    await service.shutdown();

    expect(check.stop.signal.aborted).toBe(true);
    await expect(context.scanRows()).resolves.toEqual([]);
    await expect(context.candidates()).resolves.toEqual([]);
    const detector = new ControlledBreakDetector();
    const nextBoot = new BreakScanService({
      breaks: new BreakScanRepository(db),
      detect: detector.detect,
      readState: detector.readState,
      isScanning: () => false,
      now: () => FIXTURE_TIME,
      log: recordingLog(),
    });
    nextBoot.lookAgain();
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    await nextBoot.shutdown();
  });

  it("saves nothing for an item removed from the catalog during its check", async () => {
    const context = await setup();
    const { service, db } = context;
    await service.request("a");
    await service.request("b");
    const check = await context.started(1);

    await runImmediateTransaction(db, (trx) =>
      removeFromCatalog(trx, { mediaItemIds: ["a"] }, FIXTURE_TIME),
    );
    check.resolve(FOUND);

    await context.started(2);
    await expect(context.scanRows()).resolves.toEqual([]);
    await expect(context.candidates()).resolves.toEqual([]);
    await expect(service.read("a")).resolves.toBeUndefined();
  });

  it("checks a replaced file again when asked during its check, storing nothing of the mix", async () => {
    const context = await setup();
    const { service, detector } = context;
    await service.request("a");
    const old = await context.started(1);
    detector.stamp = { fileSize: 900, fileModifiedAt: 2_600 };
    await context.catalogNewVersion();
    await expect(service.request("a")).resolves.toBe("requested");
    old.resolve(FOUND);

    const renewed = await context.started(2);
    await expect(context.scanRows()).resolves.toEqual([]);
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
    ["replaced", { fileSize: 700, fileModifiedAt: 2_600 }],
    ["deleted", { fileSize: null, fileModifiedAt: null }],
  ])(
    "stores no result for a file %s on disk during its check, and moves on",
    async (_, stamp) => {
      const context = await setup();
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

      await expect(context.settled("a")).resolves.toMatchObject({
        state: "failed",
        failureReason: "The file changed or could not be read during the check",
        breakPoints: [FADE],
      });
      await expect(context.candidates()).resolves.toHaveLength(1);
      // "b" has its turn; the fake disk says the same of it, so it may fail.
      await vi.waitFor(async () =>
        expect((await service.read("b"))?.request).not.toBe("waiting"),
      );
    },
  );

  it("leaves nothing waiting after a refused request", async () => {
    const context = await setup();
    const { service, detector, db } = context;
    await service.request("a");
    const check = await context.started(1);
    detector.stamp = { fileSize: null, fileModifiedAt: null };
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
    const context = await setup();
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

  it("ends a renewed request for a file that is gone, instead of repeating it", async () => {
    const context = await setup();
    const { service, detector } = context;
    await service.request("a");
    const check = await context.started(1);
    await service.request("a");
    detector.stamp = { fileSize: null, fileModifiedAt: null };
    check.reject(new BreakDetectionError("No such file"));

    await expect(context.settled("a")).resolves.toMatchObject({
      state: "failed",
    });
    // Nothing is decoded once the file cannot be read.
    expect(detector.started).toHaveLength(1);
  });

  it("stores no result when a scan catalogs a new version during the check", async () => {
    const context = await setup();
    await context.service.request("a");
    const check = await context.started(1);
    // Replaced before the check started, so the disk never changes during it.
    await context.catalogNewVersion();
    check.resolve(FOUND);

    await expect(context.settled("a")).resolves.toMatchObject({
      state: "failed",
    });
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
      const context = await setup();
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
      check.resolve(FOUND);

      await expect(context.settled("a")).resolves.toMatchObject({
        state: "failed",
      });
      await expect(context.candidates()).resolves.toEqual([]);
    },
  );

  it("checks an unchanged file once when asked again during its check", async () => {
    const context = await setup();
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
    const context = await setup();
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
    const context = await setup();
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
      const context = await setup();
      const { service, breaks, scan, detector } = context;
      const barrier = createBarrier();
      const findNext = breaks.findNextRequested.bind(breaks);
      vi.spyOn(breaks, "findNextRequested").mockImplementation(async () => {
        const target = await findNext();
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
    const context = await setup();
    const { service } = context;
    await service.request("a");
    (await context.started(1)).reject(new BreakDetectionError("Interrupted"));

    await service.shutdown();

    await expect(context.scanRows()).resolves.toEqual([]);
    await expect(service.read("a")).resolves.toMatchObject({
      request: "waiting",
    });
  });

  it("keeps a request waiting while its file is missing, without holding up others", async () => {
    const context = await setup();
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
    const context = await setup();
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
