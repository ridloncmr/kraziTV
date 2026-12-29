import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaItemRepository } from "../../media-items/persistence/media-item-repository.js";
import { setUpBreakScanChannel } from "../../testing/break-scan-channel-setup.js";
import {
  failure,
  FOUND,
  HOUR,
  MINUTE,
  TWO_MARKS,
} from "../../testing/break-scan-setup.js";
import {
  FIXTURE_TIME,
  insertTitledItems,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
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
      counts: { checking: 0, up_next: 0, checked: 0, failed: 0 },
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
          isScanning: false,
          maxRunning: 1,
          running: new Map(),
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
