import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";
import {
  setUpBreakScanChannel,
  STAMP,
} from "../../testing/break-scan-channel-setup.js";
import {
  failure,
  FOUND,
  GONE,
  HOUR,
  MINUTE,
  TWO_MARKS,
} from "../../testing/break-scan-setup.js";
import {
  FIXTURE_TIME,
  insertTitledItems,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { flushMicrotasks } from "../../testing/flush-microtasks.js";
import { createBarrier } from "../../testing/test-barrier.js";
import { countQueries } from "../../testing/query-counter.js";
import { cleanUpTestEnvironment } from "../../testing/test-environment.js";
import { BreakScanOverview } from "./break-scan-overview.js";
import type { CheckedFilter, FileList } from "./contracts.js";

afterEach(cleanUpTestEnvironment);

/** As many finished files as an estimate needs. */
const TEN = Array.from({ length: 10 }, (_, index) => `done-${index}`);
const LISTS = ["checking", "up_next", "checked", "failed"] as const;

/** Reports on the channel setup, where "a" and "b" are to be checked unasked. */
async function setUp(maxRunning = 1) {
  const context = await setUpBreakScanChannel(maxRunning);
  const { service, clock, detector } = context;
  const counted = countQueries(context.db);
  const overview = new BreakScanOverview({
    db: counted.db,
    breakScans: service,
    mediaItems: new MediaItemRepository(counted.db),
    now: clock.now,
  });
  const rows = async (list: FileList, filter?: CheckedFilter, search = "") =>
    (await overview.list({ list, filter, search, limit: 50, offset: 0 })).files;
  const ids = async (...query: Parameters<typeof rows>) =>
    (await rows(...query)).map(({ item }) => item.id);
  /** Every list's files, once its count is shown to agree. */
  const lists = async () => {
    const { counts } = await overview.status();
    const found: Partial<Record<FileList, string[]>> = {};
    for (const list of LISTS) {
      found[list] = await ids(list);
      expect(counts[list]).toBe(found[list].length);
    }
    return found;
  };
  /** Waits until the files are listed so; checks end a moment after they settle. */
  const listed = (expected: Partial<Record<FileList, string[]>>) =>
    vi.waitFor(async () =>
      expect(await lists()).toEqual({
        checking: [],
        up_next: [],
        checked: [],
        failed: [],
        ...expected,
      }),
    );
  /** Fails the nth check, and the retry an hour later. */
  const failTwice = async (first: number) => {
    (await context.started(first)).reject(failure());
    await context.passAnHour();
    (await context.started(first + 1)).reject(failure());
  };
  /** Stores a request as one for many files does. */
  const requestInBulk = (id: string, includesChapterMarks: 0 | 1) =>
    context.db
      .insertInto("media_break_requests")
      .values({
        media_item_id: id,
        goes_first: 0,
        runs_while_paused: 0,
        includes_chapter_marks: includesChapterMarks,
        requested_at: clock.now(),
      })
      .execute();
  /** Stores finished checks of new items, of the fixture's two hours each. */
  const finishOthers = async (names: string[]) => {
    await insertTitledItems(context.db, names);
    await context.db
      .insertInto("media_break_scans")
      .values(
        names.map((id) => ({
          media_item_id: id,
          state: "checked" as const,
          rules_version: 1,
          finished_at: FIXTURE_TIME,
          took_ms: MINUTE,
        })),
      )
      .execute();
  };
  return {
    ...context,
    counted,
    finishOthers,
    overview,
    rows,
    ids,
    listed,
    failTwice,
    requestInBulk,
    /** Has the catalog hold another version of an item than the disk. */
    replaceOnDisk: (id: string) =>
      detector.stamps.set(`/media/movies/${id}.mkv`, {
        fileSize: 900,
        fileModifiedAt: 2_600,
      }),
  };
}

describe("BreakScanOverview.status", () => {
  it("has nothing to check until something was or a channel has commercials", async () => {
    const { overview, channelIds } = await setUp();
    channelIds.length = 0;

    await expect(overview.status()).resolves.toEqual({
      state: "nothing_to_check",
      hasStartedUnasked: false,
      cannotUseFfmpeg: false,
      uncheckedShows: { count: 0, channelNumber: null },
      counts: { checking: 0, up_next: 0, checked: 0, failed: 0 },
      waiting: { forRetry: 0, forFile: 0 },
      totalCount: 0,
      lastFinishedAt: null,
      nextDayMsLeft: null,
      allMsLeft: null,
    });
  });

  it("is running, then caught up, with the counts the database gives", async () => {
    const context = await setUp();
    const { overview, service, clock, db } = context;
    service.lookAgain();
    const first = await context.started(1);
    await expect(overview.status()).resolves.toMatchObject({
      state: "running",
      counts: { checking: 1, up_next: 1, checked: 0 },
      totalCount: 2,
    });

    clock.advance(MINUTE);
    first.resolve(FOUND);
    await context.checkAll();

    const { checked } = await db
      .selectFrom("media_break_scans")
      .select((eb) => eb.fn.countAll<number>().as("checked"))
      .where("state", "=", "checked")
      .executeTakeFirstOrThrow();
    await expect(overview.status()).resolves.toMatchObject({
      state: "caught_up",
      counts: { checking: 0, up_next: 0, checked },
      totalCount: checked,
      lastFinishedAt: FIXTURE_TIME + MINUTE,
    });
  });

  it("counts each list as the database's own rows do", async () => {
    const context = await setUp();
    const { overview, service, db } = context;
    for (const id of ["c", "d"]) await context.addToChannel(id);
    const ended = { ...STAMP, finished_at: FIXTURE_TIME, tries: 0 };
    await db
      .insertInto("media_break_scans")
      .values([
        {
          ...ended,
          media_item_id: "a",
          state: "checked",
          rules_version: 1,
          took_ms: MINUTE,
        },
        {
          ...ended,
          media_item_id: "b",
          state: "failed",
          failure_reason: "FFmpeg failed",
          tries: 2,
        },
      ])
      .execute();
    service.lookAgain();
    await context.started(1);

    // A check under way has counted its try; a file in line has no row yet.
    const rows = await db
      .selectFrom("media_collection_items as members")
      .leftJoin(
        "media_break_scans as scans",
        "scans.media_item_id",
        "members.media_item_id",
      )
      .select(["scans.state", "scans.tries"])
      .execute();
    const having = (state: string | null) =>
      rows.filter((row) => row.state === state).length;
    const { counts, totalCount } = await overview.status();
    expect(counts).toEqual({
      checking: having("unchecked"),
      up_next: having(null),
      checked: having("checked"),
      failed: having("failed"),
    });
    expect(counts).toEqual({ checking: 1, up_next: 1, checked: 1, failed: 1 });
    // What could not be checked is left out, so that progress can reach its end.
    expect(totalCount).toBe(3);
    await context.listed({
      checking: ["c"],
      up_next: ["d"],
      checked: ["a"],
      failed: ["b"],
    });
  });

  it("waits for a media scan once the checks under way have ended", async () => {
    const context = await setUp();
    const { overview, service, scan } = context;
    service.lookAgain();
    const check = await context.started(1);
    scan.running = true;
    await expect(overview.status()).resolves.toMatchObject({
      state: "running",
    });

    check.resolve(FOUND);

    await vi.waitFor(async () =>
      expect(await overview.status()).toMatchObject({
        state: "waiting_for_media_scan",
        counts: { up_next: 1, checked: 1 },
      }),
    );
  });

  it("is paused whatever else is true, even with nothing left", async () => {
    const context = await setUp();
    const { overview, service, scan } = context;
    await service.pause();
    scan.running = true;
    await expect(overview.status()).resolves.toMatchObject({
      state: "paused",
      counts: { up_next: 2 },
    });

    scan.running = false;
    await service.resume();
    await context.checkAll();
    await service.pause();
    await expect(overview.status()).resolves.toMatchObject({
      state: "paused",
      totalCount: 2,
    });
  });

  it("estimates once ten files have finished, the next day's shows apart", async () => {
    const context = await setUp();
    const { overview, service, setItem } = context;
    await context.finishOthers(TEN.slice(1));
    await service.pause();
    await setItem("a", { duration_ms: HOUR });
    await setItem("b", { duration_ms: 4 * HOUR });
    await context.airs("a", 30);
    await context.airs("b", 23);
    await expect(overview.status()).resolves.toMatchObject({
      nextDayMsLeft: null,
      allMsLeft: null,
    });

    await context.finishOthers(TEN.slice(0, 1));
    overview.allChanged();

    await expect(overview.status()).resolves.toMatchObject({
      nextDayMsLeft: 2 * MINUTE,
      allMsLeft: 2.5 * MINUTE,
    });
  });

  it("counts whatever goes before the next day's shows as time until they are ready", async () => {
    const context = await setUp();
    const { overview, service } = context;
    await service.pause();
    await context.airs("b", 1);
    await context.finishOthers(TEN);
    // Asked for, so it is checked before "b", though it airs nowhere.
    await context.requestInBulk("d", 1);

    await expect(overview.status()).resolves.toMatchObject({
      nextDayMsLeft: 2 * MINUTE,
      allMsLeft: 3 * MINUTE,
    });
  });
});

describe("BreakScanOverview.status, for the tray", () => {
  it("says that work started by itself only once it did, not for what was asked", async () => {
    const context = await setUp();
    const { overview, service } = context;
    await service.pause();
    await service.request("d");
    (await context.started(1)).resolve(FOUND);
    await context.listed({ up_next: ["a", "b"], checked: ["d"] });
    await expect(overview.status()).resolves.toMatchObject({
      hasStartedUnasked: false,
    });

    await service.resume();
    await context.checkAll();

    await expect(overview.status()).resolves.toMatchObject({
      state: "caught_up",
      hasStartedUnasked: true,
    });
  });

  it("counts the shows of channels with commercials that Resume would have checked", async () => {
    const context = await setUp();
    const { overview, service, db } = context;
    const { number: channelNumber } = channelFixture;
    /** What the paused reminder reads. */
    const unchecked = async () => (await overview.status()).uncheckedShows;
    for (const id of ["c", "marked", "retried", "given-up"]) {
      if (id !== "c") await insertTitledItems(db, [id]);
      await context.addToChannel(id);
    }
    await context.readChapters("marked", TWO_MARKS);
    await db
      .insertInto("media_break_scans")
      .values(
        [
          { media_item_id: "c", state: "checked" as const, tries: 0 },
          { media_item_id: "retried", state: "failed" as const, tries: 1 },
          { media_item_id: "given-up", state: "failed" as const, tries: 2 },
        ].map((row) => ({
          ...row,
          rules_version: row.state === "checked" ? 1 : null,
          took_ms: row.state === "checked" ? MINUTE : null,
          failure_reason: row.state === "failed" ? "It broke" : null,
          probed_file_size: 700,
          probed_file_modified_at: 1_600,
          finished_at: FIXTURE_TIME,
        })),
      )
      .execute();
    await service.pause();
    // "a", "b", and the one whose retry is still to come.
    expect(await unchecked()).toEqual({ count: 3, channelNumber });

    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "other", number: "7", name: "Other" })
      .execute();
    context.channelIds.push("other");
    overview.allChanged();
    expect(await unchecked()).toEqual({ count: 3, channelNumber: null });
  });

  it("leaves out shows that are not on the disk, which Resume cannot check", async () => {
    const context = await setUp();
    const { overview, service, detector } = context;
    detector.stamps.set("/media/movies/a.mkv", GONE);
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await context.listed({ checked: ["b"] });
    await service.pause();

    await expect(overview.status()).resolves.toMatchObject({
      waiting: { forFile: 1 },
      uncheckedShows: { count: 0 },
    });
  });
});

describe("BreakScanOverview.status, estimating", () => {
  it("leaves airings on a channel without commercials out of the next day", async () => {
    const context = await setUp();
    const { overview, service, db } = context;
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "other", number: "7", name: "Other" })
      .execute();
    await context.addToChannel("c");
    await context.finishOthers(TEN);
    await service.pause();
    await context.airs("a", 1);
    // Last in the order, since the channel it airs on plays no commercials.
    await context.airs("c", 3, "other");

    await expect(overview.status()).resolves.toMatchObject({
      nextDayMsLeft: MINUTE,
      allMsLeft: 3 * MINUTE,
    });
  });

  it("never has everything ready before the next day's shows, also with a long one part done", async () => {
    const context = await setUp(4);
    const { overview, service, clock } = context;
    await context.finishOthers(TEN);
    // The fixture's two hours take a minute, so this takes ten.
    await context.setItem("a", { duration_ms: 20 * HOUR });
    await context.airs("a", 1);
    const estimates = { nextDayMsLeft: 10 * MINUTE, allMsLeft: 10 * MINUTE };
    await service.pause();
    await expect(overview.status()).resolves.toMatchObject(estimates);

    await service.resume();
    await context.started(2);
    clock.advance(3 * MINUTE);

    await expect(overview.status()).resolves.toMatchObject({
      counts: { checking: 2, up_next: 0 },
      ...estimates,
    });
  });

  it("still estimates while finished files wait to be checked again", async () => {
    const context = await setUp();
    const { overview, service } = context;
    await context.finishOthers(TEN);
    await service.pause();
    for (const id of TEN) await context.requestInBulk(id, 1);

    await expect(overview.status()).resolves.toMatchObject({
      counts: { checked: 0, up_next: 12 },
      allMsLeft: 12 * MINUTE,
    });
  });

  it("does not call a failure the last file finished", async () => {
    const context = await setUp();
    const { overview, service, clock } = context;
    service.lookAgain();
    await context.checkAll();
    clock.advance(HOUR);
    await service.request("a");
    (await context.started(3)).reject(failure());

    await vi.waitFor(async () =>
      expect(await overview.status()).toMatchObject({
        counts: { checking: 0, checked: 2 },
        waiting: { forRetry: 1 },
        lastFinishedAt: FIXTURE_TIME,
      }),
    );
  });
});

describe("BreakScanOverview.list", () => {
  it("lists what waits in the order it runs, with when and where it airs", async () => {
    const context = await setUp();
    const { service, clock, rows } = context;
    await context.addToChannel("c");
    await context.airs("b", 2);
    await context.airs("a", 3);
    await service.pause();
    await context.requestInBulk("d", 1);
    await context.listed({ up_next: ["d", "b", "a", "c"] });

    const { id, number, name } = channelFixture;
    const airings = (await rows("up_next")).map((row) => row.nextAiring);
    expect(airings).toEqual([
      null,
      { startsAt: FIXTURE_TIME + 2 * HOUR, channel: { id, number, name } },
      { startsAt: FIXTURE_TIME + 3 * HOUR, channel: { id, number, name } },
      null,
    ]);

    await service.checkNext("a");
    await context.listed({ up_next: ["a", "d", "b", "c"] });
    clock.advance(1);
    await service.checkNext("c");
    await context.listed({ up_next: ["c", "a", "d", "b"] });
    await service.resume();
    await context.checkAll();
    expect(context.checked()).toEqual(["c", "a", "d", "b"]);
  });

  /** Settles checks one by one, each the one listed first just before. */
  const expectListedOrder = async (
    { ids, started, checked }: Awaited<ReturnType<typeof setUp>>,
    from: number,
    to: number,
  ) => {
    for (let count = from; count < to; count++) {
      // Listed first itself until it has started.
      const check = await started(count);
      const [next] = await ids("up_next");
      check.resolve(FOUND);
      await started(count + 1);
      expect(checked()[count]).toBe(next);
    }
  };

  it("lists first what is checked next, whatever was asked for and whenever it airs", async () => {
    const context = await setUp();
    const { service, db, clock } = context;
    await insertTitledItems(db, ["e", "f", "g"]);
    for (const id of ["c", "e", "f", "g"]) await context.addToChannel(id);
    // Asked for in an order other than the one they air in.
    await context.requestInBulk("d", 1);
    clock.advance(1);
    await context.requestInBulk("f", 1);
    clock.advance(1);
    await context.requestInBulk("e", 1);
    await context.airs("e", 1);
    await context.airs("f", 3);
    await context.airs("g", 2);
    await service.checkNext("c");
    service.lookAgain();

    await expectListedOrder(context, 1, 7);
  });

  it("lists a file whose retry comes due while others are checked in its turn", async () => {
    const context = await setUp();
    const { service, clock, ids } = context;
    for (const id of ["c", "d"]) await context.addToChannel(id);
    await context.airs("a", 5);
    service.lookAgain();
    (await context.started(1)).reject(failure());
    await context.started(2);
    clock.advance(30 * MINUTE);
    // A media scan ended, so the order is worked out half an hour in.
    service.lookAgain();
    await expect(ids("up_next")).resolves.toEqual(["c", "d"]);

    clock.advance(30 * MINUTE - 1);
    await expect(ids("up_next")).resolves.toEqual(["c", "d"]);
    clock.advance(1);

    await expect(ids("up_next")).resolves.toEqual(["a", "c", "d"]);
    await expectListedOrder(context, 2, 5);
  });

  it("moves a file back once the program it was in front for has started", async () => {
    const context = await setUp();
    const { service, clock, ids } = context;
    for (const id of ["c", "d"]) await context.addToChannel(id);
    await context.airs("a", 0.1);
    await context.airs("b", 0.2);
    await context.airs("c", 0.5);
    await context.airs("d", 2);
    service.lookAgain();
    await context.started(1);
    await expect(ids("up_next")).resolves.toEqual(["b", "c", "d"]);

    clock.advance(35 * MINUTE);

    await expect(ids("up_next")).resolves.toEqual(["d", "b", "c"]);
    await expectListedOrder(context, 1, 4);
  });

  it("works the order out once a minute at most as retries come due", async () => {
    const context = await setUp();
    const { service, clock, ids } = context;
    await context.addToChannel("c");
    service.lookAgain();
    const first = await context.started(1);
    first.reject(failure());
    const second = await context.started(2);
    clock.advance(MINUTE / 2);
    second.reject(failure());
    await context.started(3);
    clock.advance(HOUR - MINUTE / 2);
    await expect(ids("up_next")).resolves.toEqual(["a"]);

    // The retry of "b" is due, but the order is half a minute old.
    clock.advance(MINUTE / 2);
    await expect(ids("up_next")).resolves.toEqual(["a"]);
    clock.advance(MINUTE / 2 - 1);
    await expect(ids("up_next")).resolves.toEqual(["a"]);
    clock.advance(1);
    await expect(ids("up_next")).resolves.toEqual(["a", "b"]);
    await expectListedOrder(context, 3, 5);
  });

  it("moves a file asked for among many back as soon as its program starts", async () => {
    const context = await setUp();
    const { service, clock, scan, ids, rows, db } = context;
    await insertTitledItems(db, ["e", "f"]);
    // Under an hour, after which the order's own age has everything read again.
    await context.airs("d", 0.5);
    await context.airs("d", 9);
    await context.airs("e", 5);
    // Held, so that nothing but time changes.
    scan.running = true;
    await expect(ids("up_next")).resolves.toEqual(["a", "b"]);
    await service.requestMany(
      { kind: "items", mediaItemIds: ["f", "e", "d"] },
      false,
    );
    await expect(ids("up_next")).resolves.toEqual(["d", "e", "f", "a", "b"]);
    const upNext = async () =>
      (await rows("up_next")).map(({ item, nextAiring }) => [
        item.id,
        nextAiring && (nextAiring.startsAt - FIXTURE_TIME) / HOUR,
      ]);
    // Read half a minute before, so that reading is not due again for its age.
    clock.advance(HOUR / 2 - MINUTE / 2);
    const left = [
      ["a", null],
      ["b", null],
    ];
    await expect(upNext()).resolves.toEqual([
      ["d", 0.5],
      ["e", 5],
      ["f", null],
      ...left,
    ]);

    clock.advance(MINUTE / 2);

    await expect(upNext()).resolves.toEqual([
      ["e", 5],
      ["d", 9],
      ["f", null],
      ...left,
    ]);
    scan.running = false;
    // Starts a check without having anything read again.
    await service.checkNext("f");
    await expectListedOrder(context, 1, 5);
  });

  it("lists what a pause stopped in its turn again", async () => {
    const context = await setUp();
    const { service } = context;
    service.lookAgain();
    await context.started(1);
    await context.listed({ checking: ["a"], up_next: ["b"] });

    await service.pause();

    await context.listed({ up_next: ["a", "b"] });
  });

  it("prefers the channel whose airing decides the order", async () => {
    const context = await setUp();
    const { db, rows, service } = context;
    await db
      .insertInto("channels")
      .values([
        { ...channelFixture, id: "other", number: "7", name: "Other" },
        { ...channelFixture, id: "off", number: "8", name: "Off", enabled: 0 },
      ])
      .execute();
    await service.pause();
    await context.airs("a", 5);
    await context.airs("a", 1, "other");
    await context.airs("b", 1, "off");
    await context.airs("d", 4, "other");
    await context.requestInBulk("d", 1);

    const airings = (await rows("up_next")).map(({ item, nextAiring }) => [
      item.id,
      nextAiring?.channel.id,
    ]);
    expect(airings).toEqual([
      ["d", "other"],
      ["a", channelFixture.id],
      ["b", undefined],
    ]);
  });

  it("says how long each check has been going", async () => {
    const context = await setUp(2);
    const { service, clock, rows } = context;
    service.lookAgain();
    await context.started(2);
    clock.advance(3 * MINUTE);

    const running = (await rows("checking")).map(({ item, runningMs }) => [
      item.id,
      runningMs,
    ]);
    expect(running).toEqual([
      ["a", 3 * MINUTE],
      ["b", 3 * MINUTE],
    ]);
  });

  it("lists a file checked again as waiting, then as checked, newest first", async () => {
    const context = await setUp();
    const { service, clock, scan } = context;
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    const second = await context.started(2);
    clock.advance(MINUTE);
    second.resolve(FOUND);
    await context.listed({ checked: ["b", "a"] });

    scan.running = true;
    await service.request("a");
    await context.listed({ up_next: ["a"], checked: ["b"] });

    scan.running = false;
    clock.advance(MINUTE);
    service.lookAgain();
    (await context.started(3)).resolve(FOUND);
    await context.listed({ checked: ["a", "b"] });
  });

  it("lists a file as one that could not be checked only after its second failure", async () => {
    const context = await setUp();
    const { service, rows, ids, overview } = context;
    await context.setItem("b", { status: "missing" });
    service.lookAgain();
    (await context.started(1)).reject(failure());
    // Its retry is not due for an hour, so it is not waiting yet either.
    await context.listed({});
    await expect(overview.status()).resolves.toMatchObject({
      state: "caught_up",
      waiting: { forRetry: 1, forFile: 0 },
      totalCount: 0,
    });

    await context.passAnHour();
    (await context.started(2)).reject(failure());
    await context.listed({ failed: ["a"] });
    await expect(rows("failed")).resolves.toMatchObject([
      { failureReason: "FFmpeg exited with code 1", trustedCount: 0 },
    ]);

    // A new version of the file has not failed.
    await context.catalogNewVersion();
    await service.pause();
    overview.allChanged();
    await expect(ids("up_next")).resolves.toEqual(["a"]);
    await expect(ids("failed")).resolves.toEqual([]);
  });

  it("keeps a checked file's earlier result listed while its next check has failed once", async () => {
    const context = await setUp();
    const { service } = context;
    service.lookAgain();
    await context.checkAll();
    await service.request("a");
    (await context.started(3)).reject(failure());
    await context.listed({ checked: ["a", "b"] });

    await context.passAnHour();
    (await context.started(4)).reject(failure());
    await context.listed({ checked: ["b"], failed: ["a"] });
  });

  it("lists a file that failed twice under its chapter marks once it has enough", async () => {
    const context = await setUp();
    const { service, ids, overview } = context;
    await context.setItem("b", { status: "missing" });
    service.lookAgain();
    await context.failTwice(1);
    await context.listed({ failed: ["a"] });

    await context.readChapters("a", TWO_MARKS);
    service.lookAgain();

    await context.listed({});
    await expect(ids("checked", "uses_chapter_marks")).resolves.toEqual(["a"]);
    await expect(overview.status()).resolves.toMatchObject({
      waiting: { forRetry: 0, forFile: 0 },
      totalCount: 0,
    });
  });

  it("counts no retry on a disabled media root, unless the owner asked", async () => {
    const context = await setUp();
    const { service, overview, db } = context;
    service.lookAgain();
    (await context.started(1)).reject(failure());
    (await context.started(2)).reject(failure());
    await context.listed({});
    await expect(overview.status()).resolves.toMatchObject({
      waiting: { forRetry: 2, forFile: 0 },
    });

    await db.updateTable("media_roots").set({ enabled: 0 }).execute();
    await context.requestInBulk("a", 0);
    service.lookAgain();

    await expect(overview.status()).resolves.toMatchObject({
      waiting: { forRetry: 1, forFile: 0 },
    });
    // The one counted does come, and the other one does not.
    await context.passAnHour();
    (await context.started(3)).resolve(FOUND);
    await context.listed({ checked: ["a"] });
    expect(context.checked()).toEqual(["a", "b", "a"]);
    await expect(overview.status()).resolves.toMatchObject({
      waiting: { forRetry: 0, forFile: 0 },
    });
  });

  it("counts a file that is not on the disk apart, and is not running for it", async () => {
    const context = await setUp();
    const { service, detector, overview, timers } = context;
    detector.stamps.set("/media/movies/a.mkv", GONE);
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);

    await context.listed({ checked: ["b"] });
    await expect(overview.status()).resolves.toMatchObject({
      state: "caught_up",
      waiting: { forRetry: 0, forFile: 1 },
      totalCount: 1,
    });

    // It is back when it is next looked for, an hour later.
    detector.stamps.delete("/media/movies/a.mkv");
    timers.fire(HOUR);
    await context.listed({ checking: ["a"], checked: ["b"] });
    await expect(overview.status()).resolves.toMatchObject({
      state: "running",
      waiting: { forFile: 0 },
    });
  });

  it.each([
    ["did not find", { status: "missing" }],
    [
      "could not read",
      { status: "probe_failed", probe_error: "Cut short", duration_ms: null },
    ],
  ])(
    "lists a file that a media scan %s as being checked until that ends",
    async (_, found) => {
      const context = await setUp();
      const { service, overview, scan } = context;
      await context.setItem("b", { status: "missing" });
      service.lookAgain();
      const check = await context.started(1);
      await context.listed({ checking: ["a"] });

      scan.running = true;
      await context.setItem("a", found);
      scan.running = false;
      service.lookAgain();

      await context.listed({ checking: ["a"] });
      await expect(overview.status()).resolves.toMatchObject({
        state: "running",
        totalCount: 1,
      });
      // An edit has only this file read again.
      await service.edit("a", { kind: "keep_whole", keepWhole: true });
      await context.listed({ checking: ["a"] });

      check.resolve(FOUND);

      await context.listed({});
      await expect(overview.status()).resolves.toMatchObject({
        state: "caught_up",
        totalCount: 0,
      });
    },
  );

  it("counts files on a media root that cannot be read the same way, asked for or not", async () => {
    const context = await setUp();
    const { service, detector, overview, channelIds } = context;
    detector.isRootListed = false;
    detector.stamps.set("/media/movies/a.mkv", GONE);
    await context.requestInBulk("d", 1);
    await context.requestInBulk("a", 1);
    service.lookAgain();

    await vi.waitFor(async () =>
      expect(await overview.status()).toMatchObject({
        state: "caught_up",
        counts: { checking: 0, up_next: 0 },
        waiting: { forRetry: 0, forFile: 3 },
      }),
    );

    // Without a channel, nobody wants "b" checked any more.
    channelIds.length = 0;
    await service.pause();
    overview.allChanged();
    await expect(overview.status()).resolves.toMatchObject({
      waiting: { forFile: 2 },
    });
  });

  it("lists a file replaced since the last media scan as one that could not be checked", async () => {
    const context = await setUp();
    const { service, rows, ids, overview } = context;
    context.replaceOnDisk("a");
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await context.listed({ failed: ["a"], checked: ["b"] });
    await expect(rows("failed")).resolves.toMatchObject([
      { failureReason: "The file changed since the last media scan" },
    ]);

    // A media scan catalogs the file that is there now.
    await context.catalogNewVersion();
    await service.pause();
    overview.allChanged();
    await expect(ids("failed")).resolves.toEqual([]);
    await expect(ids("up_next")).resolves.toEqual(["a"]);
  });

  it("says a file was replaced only until a media scan has read the new one", async () => {
    const context = await setUp();
    const { service, rows, overview, channelIds } = context;
    await service.edit("a", { kind: "keep_whole", keepWhole: true });
    context.replaceOnDisk("a");
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    await context.listed({ failed: ["a"], checked: ["b"] });

    // Enough marks of its own, or no channel to play it: no check follows.
    await context.catalogNewVersion();
    channelIds.length = 0;
    overview.allChanged();
    const unchecked = { failureReason: null, isChecked: false };
    await expect(rows("checked", "edited")).resolves.toMatchObject([
      { ...unchecked, usesChapterMarks: false },
    ]);
    await context.readChapters("a", TWO_MARKS);
    overview.allChanged();
    await expect(rows("checked", "uses_chapter_marks")).resolves.toMatchObject([
      { ...unchecked, usesChapterMarks: true },
    ]);
  });

  it("goes by the request whether a file with enough marks of its own is waiting", async () => {
    const context = await setUp();
    const { service, ids, overview } = context;
    await context.setItem("b", { status: "missing" });
    await context.readChapters("a", TWO_MARKS);
    await context.readChapters("d", TWO_MARKS);
    await service.pause();
    await context.requestInBulk("a", 0);
    await context.requestInBulk("d", 1);

    await context.listed({ up_next: ["d"] });
    await expect(ids("checked", "uses_chapter_marks")).resolves.toEqual(["a"]);
    await expect(overview.status()).resolves.toMatchObject({ totalCount: 1 });
  });

  it("moves a file to its chapter marks once a check has read them", async () => {
    const context = await setUp();
    const { service, detector, ids } = context;
    await context.listed({ up_next: ["a", "b"] });
    detector.chapters.set("/media/movies/a.mkv", TWO_MARKS);
    service.lookAgain();
    await context.started(1);

    await context.listed({ checking: ["b"] });
    await expect(ids("checked", "uses_chapter_marks")).resolves.toEqual(["a"]);
  });

  it("filters the checked files, and finds edited ones that never were", async () => {
    const context = await setUp();
    const { service, ids, rows } = context;
    service.lookAgain();
    (await context.started(1)).resolve(FOUND);
    (await context.started(2)).resolve({ ...FOUND, candidates: [] });
    await context.listed({ checked: ["a", "b"] });
    await expect(ids("checked", "has_breaks")).resolves.toEqual(["a"]);
    await expect(ids("checked", "none_found")).resolves.toEqual(["b"]);
    await expect(ids("checked", "edited")).resolves.toEqual([]);

    await service.edit("b", { kind: "add", instantMs: 50 * MINUTE });
    await service.edit("c", { kind: "keep_whole", keepWhole: true });

    await expect(ids("checked", "none_found")).resolves.toEqual([]);
    await expect(ids("checked", "edited")).resolves.toEqual(["b", "c"]);
    await expect(rows("checked", "edited")).resolves.toMatchObject([
      { trustedCount: 1, isEdited: true, isFileChanged: false },
      { trustedCount: 0, noBreaks: true, finishedAt: null },
    ]);
  });

  it("marks a file that changed after the owner edited it", async () => {
    const context = await setUp();
    const { service, rows, overview } = context;
    await service.pause();
    await service.edit("a", { kind: "add", instantMs: 50 * MINUTE });
    await context.catalogNewVersion();
    overview.allChanged();

    await expect(rows("up_next")).resolves.toMatchObject([
      { isEdited: true, isFileChanged: true },
      { isEdited: false, isFileChanged: false },
    ]);
  });

  it("pages and searches, and counts what the search keeps", async () => {
    const context = await setUp();
    const { overview, service, db } = context;
    await insertTitledItems(db, ["Night Court 1", "Night Court 2"]);
    for (const id of ["Night Court 1", "Night Court 2"]) {
      await context.addToChannel(id);
    }
    await service.pause();
    const page = async (search: string, limit: number, offset: number) => {
      const { files, total } = await overview.list({
        list: "up_next",
        search,
        limit,
        offset,
      });
      return { ids: files.map(({ item }) => item.id), total };
    };

    await expect(page("", 2, 1)).resolves.toEqual({
      ids: ["b", "Night Court 1"],
      total: 4,
    });
    await expect(page("night COURT", 1, 1)).resolves.toEqual({
      ids: ["Night Court 2"],
      total: 2,
    });
    await expect(page("nothing", 5, 0)).resolves.toEqual({ ids: [], total: 0 });
  });
});

describe("BreakScanOverview, read every second", () => {
  it("reads nothing again until something changes, or a minute has passed", async () => {
    const context = await setUp();
    const { overview, counted, clock, service } = context;
    await service.pause();
    await overview.status();
    const before = counted.count();
    await Promise.all([overview.status(), overview.status()]);
    expect(counted.count()).toBe(before);

    clock.advance(MINUTE);
    await Promise.all([overview.status(), overview.status()]);
    const wholeLibrary = counted.count() - before;
    expect(wholeLibrary).toBeGreaterThan(0);

    await service.edit("a", { kind: "keep_whole", keepWhole: true });
    const edited = counted.count();
    await overview.status();
    expect(counted.count()).toBeGreaterThan(edited);
    expect(counted.count() - edited).toBeLessThan(wholeLibrary);
  });

  it("notices a resume, and what changed before it, at once", async () => {
    const context = await setUp();
    const { overview, service, ids, scan } = context;
    await service.pause();
    scan.running = true;
    await expect(ids("up_next")).resolves.toEqual(["a", "b"]);

    await context.addToChannel("c");
    await context.setItem("c", { title: "Changed" });
    await context.catalogNewVersion();
    await context.setItem("b", { status: "missing" });
    await service.resume();

    await expect(ids("up_next")).resolves.toEqual(["a", "c"]);
    await expect(overview.status()).resolves.toMatchObject({
      counts: { up_next: 2 },
    });
  });

  it("notices files removed from the catalog at once", async () => {
    const context = await setUp();
    const { overview, service } = context;
    service.lookAgain();
    await context.checkAll();
    await expect(overview.status()).resolves.toMatchObject({
      counts: { checked: 2 },
    });

    await context.setItem("a", { removed_at: FIXTURE_TIME });
    service.stopRemoved({ mediaItemIds: ["a"] });

    await expect(overview.status()).resolves.toMatchObject({
      counts: { checked: 1 },
    });
  });

  it("reads a file again whose check ends while the answer is worked out", async () => {
    const context = await setUp();
    const { overview, service, counted } = context;
    await service.pause();
    await overview.status();
    const barrier = createBarrier();
    const { transaction } = counted.db;
    // Holds the read of the first change until the second one is made.
    vi.spyOn(counted.db, "transaction").mockImplementationOnce(() => {
      const begun = transaction.call(counted.db);
      const execute = begun.execute.bind(begun);
      begun.execute = async (run) => {
        const read = await execute(run);
        await barrier.wait();
        return read;
      };
      return begun;
    });
    await service.edit("a", { kind: "keep_whole", keepWhole: true });
    const answer = overview.list({
      list: "up_next",
      search: "",
      limit: 50,
      offset: 0,
    });
    await barrier.reached;
    await service.edit("b", { kind: "keep_whole", keepWhole: true });
    barrier.release();

    expect((await answer).files.map(({ noBreaks }) => noBreaks)).toEqual([
      true,
      true,
    ]);
  });

  it("reads the library once more, not once for each change made meanwhile", async () => {
    const context = await setUp();
    const { overview, service } = context;
    await service.pause();
    const readings = vi.spyOn(service, "channelsWithCommercials");
    await overview.status();
    readings.mockClear();

    const answers = [];
    for (let change = 0; change < 10; change++) {
      overview.allChanged();
      answers.push(overview.status());
      await flushMicrotasks(20);
    }
    await Promise.all(answers);

    expect(readings.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("lets the server do other work between its reads of a large library", async () => {
    const context = await setUp();
    const { overview, service, db } = context;
    await insertTitledItems(
      db,
      Array.from({ length: 1_200 }, (_, index) => `film-${index}`),
    );
    await service.pause();
    let turns = 0;
    let isDone = false;
    const count = () => {
      turns += 1;
      if (!isDone) setImmediate(count);
    };
    setImmediate(count);

    await overview.status();
    isDone = true;

    // One before each of three chunks of files, and more before other reads.
    expect(turns).toBeGreaterThanOrEqual(5);
  });

  it("starts over after a read that failed", async () => {
    const { db } = await setUp();
    const failing = vi.spyOn(db, "selectFrom").mockImplementation(() => {
      throw new Error("The disk is gone");
    });
    const broken = new BreakScanOverview({
      db,
      breakScans: {
        watch: () => {},
        progress: () => ({
          isPaused: false,
          hasStartedUnasked: false,
          cannotUseFfmpeg: false,
          isScanning: false,
          maxRunning: 1,
          running: new Map(),
          hasLoudnessLeft: false,
          isMeasuringLoudness: false,
          missingIds: new Set(),
          unreadableRootIds: [],
        }),
        filesLeft: async () => ({
          files: [],
          workedOutAt: FIXTURE_TIME,
          look: 0,
          unreadableRootIds: [],
          nextRetryAt: Infinity,
        }),
        channelsWithCommercials: async () => [],
      },
      mediaItems: new MediaItemRepository(db),
      now: () => FIXTURE_TIME,
    });
    await expect(broken.status()).rejects.toThrow("The disk is gone");
    failing.mockRestore();

    await expect(broken.status()).resolves.toMatchObject({
      state: "nothing_to_check",
    });
  });
});
