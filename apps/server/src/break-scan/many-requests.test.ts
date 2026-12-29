import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import { setUpBreakScanChannel } from "../testing/break-scan-channel-setup.js";
import {
  failure,
  FOUND,
  MARK,
  TWO_MARKS,
} from "../testing/break-scan-setup.js";
import {
  collectionFixture,
  insertTitledItems,
  rootFixture,
} from "../testing/catalog-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";
import type { AskedFiles } from "./contracts.js";
import { CHECK_COLUMNS } from "./persistence/needs-check.js";
import {
  endNeedlessRequests,
  storeCheckNext,
  storeRequests,
} from "./persistence/store-request.js";

afterEach(cleanUpTestEnvironment);

const LIBRARY: AskedFiles = { kind: "library" };
const ROOT: AskedFiles = { kind: "media_root", mediaRootId: rootFixture.id };
/** Holds "a" and "b". */
const COLLECTION: AskedFiles = {
  kind: "collection",
  mediaCollectionId: collectionFixture.id,
};
const picked = (...mediaItemIds: string[]): AskedFiles => ({
  kind: "items",
  mediaItemIds,
});
const pathOf = (id: string) => `/media/movies/${id}.mkv`;

/** Starts the setup with no channel that has commercials, so only requests run. */
async function setUp(maxRunning = 1) {
  const context = await setUpBreakScanChannel(maxRunning);
  context.channelIds.length = 0;
  const { service, detector } = context;
  /** Waits until a check of this item left its row like this. */
  const left = (id: string, row: object) =>
    vi.waitFor(async () => {
      const rows = await context.scanRows();
      expect(rows.find((scan) => scan.media_item_id === id)).toMatchObject(row);
    });
  /** Checks one item to the end, both times it is tried when it fails. */
  const check = async (id: string, how: "found" | "failed twice") => {
    const count = detector.started.length;
    await service.request(id);
    if (how === "found") {
      (await context.started(count + 1)).resolve(FOUND);
      return left(id, { state: "checked" });
    }
    (await context.started(count + 1)).reject(failure());
    await left(id, { state: "failed", tries: 1 });
    await context.passAnHour();
    (await context.started(count + 2)).reject(failure());
    return left(id, { state: "failed", tries: 2 });
  };
  /** Checks everything asked for and gives what was decoded, in order. */
  const checkedSince = async (count: number) => {
    await context.checkAll();
    expect(await context.requested()).toEqual([]);
    return context.checked().slice(count);
  };
  return { ...context, left, check, checkedSince };
}

describe("BreakScanService, asked for many files", () => {
  it.each([
    ["the library", LIBRARY, ["b", "c", "d"], ["a", "b", "c", "d"]],
    ["a media root", ROOT, ["b", "c", "d"], ["a", "b", "c", "d"]],
    ["a collection", COLLECTION, ["b"], ["a", "b"]],
  ])(
    "checks %s, with files whose marks are enough only when included",
    async (_, files, without, all) => {
      for (const isIncluded of [false, true]) {
        const context = await setUp();
        await context.readChapters("a", TWO_MARKS);
        const asked = isIncluded ? all : without;

        await expect(
          context.service.requestMany(files, isIncluded),
        ).resolves.toBe(asked.length);
        expect(await context.checkedSince(0)).toEqual(asked);
      }
    },
  );

  it("leaves out files already checked, unless they changed", async () => {
    const context = await setUp();
    const { service } = context;
    await context.check("a", "found");
    await context.check("b", "found");
    await context.setItem("b", { probed_file_size: 900 });
    context.detector.stamps.set(pathOf("b"), {
      fileSize: 900,
      fileModifiedAt: 1_600,
    });

    for (const files of [COLLECTION, ROOT, LIBRARY]) {
      const count = context.checked().length;
      await service.pause();
      const asked = await service.requestMany(files, true);
      expect(await context.requested()).toHaveLength(asked as number);
      expect(await context.requested()).not.toContain("a");
      await service.resume();
      const isFirst = files === COLLECTION;
      expect(await context.checkedSince(count)).toEqual(
        isFirst ? ["b"] : files === ROOT ? ["c", "d"] : [],
      );
    }
  });

  it("counts a file checked once as checked, also after a later check failed", async () => {
    const context = await setUp();
    const { service } = context;
    await context.check("a", "found");
    await context.check("a", "failed twice");
    await service.pause();

    for (const [files, others] of [
      [COLLECTION, ["b"]],
      [ROOT, ["b", "c", "d"]],
      [LIBRARY, ["b", "c", "d"]],
    ] as const) {
      await expect(service.countAsked(files)).resolves.toMatchObject({
        fileCount: others.length,
        chapterMarkFileCount: 0,
      });
      await expect(service.requestMany(files, true)).resolves.toBe(
        others.length,
      );
      expect(await context.requested()).toEqual(others);
      await context.db.deleteFrom("media_break_requests").execute();
    }
    const count = context.checked().length;
    await expect(service.requestMany(picked("a"), false)).resolves.toBe(1);
    await service.resume();
    expect(await context.checkedSince(count)).toEqual(["a"]);
  });

  it("checks files on a disabled media root", async () => {
    for (const [files, ids] of [
      [LIBRARY, ["a", "b", "c", "d"]],
      [ROOT, ["a", "b", "c", "d"]],
      [COLLECTION, ["a", "b"]],
      [picked("c"), ["c"]],
    ] as const) {
      const context = await setUp();
      const { service, db } = context;
      await db.updateTable("media_roots").set({ enabled: 0 }).execute();

      await expect(service.countAsked(files)).resolves.toMatchObject({
        fileCount: ids.length,
      });
      await expect(service.requestMany(files, false)).resolves.toBe(ids.length);
      expect(await context.checkedSince(0)).toEqual(ids);
    }
  });

  it("checks picked files that use their marks or were checked before", async () => {
    const context = await setUp();
    await context.readChapters("a", TWO_MARKS);
    await context.check("b", "found");
    await context.setItem("d", { status: "missing" });

    // The last scan could not read "d", so there is nothing to look through.
    await expect(
      context.service.requestMany(picked("a", "b", "d"), false),
    ).resolves.toBe(2);
    expect(await context.checkedSince(1)).toEqual(["a", "b"]);
  });

  it("counts what it then asks for, and writes nothing to count it", async () => {
    const context = await setUp();
    const { service, db } = context;
    await insertTitledItems(db, ["e", "f"]);
    await context.setItem("f", { status: "missing" });
    await context.readChapters("a", TWO_MARKS);
    await context.readChapters("b", [MARK]);
    await context.check("c", "found");
    await context.check("d", "found");
    await service.pause();
    const rows = await context.scanRows();

    const counts = [
      [LIBRARY, [2, 1, 1]],
      [ROOT, [2, 1, 1]],
      [COLLECTION, [1, 1, 0]],
      [picked("a", "c", "e", "f"), [3, 0, 1]],
    ] as const;
    for (const [files, [fileCount, marked, unread]] of counts) {
      await expect(service.countAsked(files)).resolves.toEqual({
        fileCount,
        chapterMarkFileCount: marked,
        unreadChapterFileCount: unread,
      });
      expect(await context.requested()).toEqual([]);
      expect(await context.scanRows()).toEqual(rows);
      for (const isIncluded of [false, true]) {
        const asked = fileCount + (isIncluded ? marked : 0);
        await expect(service.requestMany(files, isIncluded)).resolves.toBe(
          asked,
        );
        expect(await context.requested()).toHaveLength(asked);
        await db.deleteFrom("media_break_requests").execute();
      }
    }
  });

  it("says what does not exist, and asks for nothing", async () => {
    const context = await setUp();
    const { service, db } = context;
    const removed = { removed_at: 1 };
    await context.setItem("d", removed);
    for (const [files, refusal] of [
      [
        picked("a", "d", "x"),
        { kind: "unknown_media_items", mediaItemIds: ["d", "x"] },
      ],
      [
        { kind: "collection", mediaCollectionId: "x" },
        { kind: "collection_not_found", mediaCollectionId: "x" },
      ],
      [
        { kind: "media_root", mediaRootId: "x" },
        { kind: "media_root_not_found", mediaRootId: "x" },
      ],
    ] as const) {
      await expect(service.requestMany(files, true)).resolves.toEqual(refusal);
      await expect(service.countAsked(files)).resolves.toEqual(refusal);
    }
    await db.updateTable("media_roots").set(removed).execute();
    await expect(service.requestMany(ROOT, true)).resolves.toMatchObject({
      kind: "media_root_not_found",
    });
    expect(await context.requested()).toEqual([]);
  });

  it("waits for a resume when asked while paused, also through a restart", async () => {
    const context = await setUp();
    const { service } = context;
    await service.pause();
    await service.requestMany(COLLECTION, false);
    // Runs all the same, and nothing else does.
    await service.request("d");
    (await context.started(1)).resolve(FOUND);
    await context.left("d", { state: "checked" });
    expect(await context.requested()).toEqual(["a", "b"]);
    expect(context.checked()).toEqual(["d"]);
    await service.shutdown();

    const detector = new ControlledBreakDetector();
    const next = context.boot(detector);
    await next.load();
    next.lookAgain();
    await next.resume();
    await vi.waitFor(() => expect(detector.started).toHaveLength(1));
    expect(detector.started[0]?.path).toBe(pathOf("a"));
    await next.shutdown();
  });

  it("goes behind single files and ahead of files left, soonest to air first", async () => {
    const context = await setUpBreakScanChannel();
    const { service, scan, clock, db } = context;
    await insertTitledItems(db, ["e", "f"]);
    await context.airs("d", 5);
    await context.airs("e", 1);
    // Files left, of which "a" airs before anything asked for.
    await context.addToChannel("c");
    await context.airs("a", 0.5);
    // Held, so that all are stored before any turn comes.
    scan.running = true;
    await service.requestMany(picked("f", "d"), false);
    clock.advance(1);
    await service.requestMany(picked("e", "b"), false);
    clock.advance(1);
    await service.checkNext("c");

    scan.running = false;
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["c", "e", "d", "f", "b", "a"]);
  });

  it("never takes anything away from an earlier request", async () => {
    const context = await setUp();
    const { service, scan, clock, db } = context;
    const stored = () =>
      db.selectFrom("media_break_requests").selectAll().execute();
    scan.running = true;
    await service.request("a");
    await service.requestMany(picked("b"), false);
    await service.checkNext("b");
    await service.requestMany(picked("c"), false);
    const before = await stored();
    clock.advance(1);

    await service.requestMany(LIBRARY, false);
    expect((await stored()).slice(0, 3)).toEqual(before);
    expect((await stored())[3]).toMatchObject({
      media_item_id: "d",
      includes_chapter_marks: 0,
    });
    await service.requestMany(LIBRARY, true);
    expect((await stored())[3]).toMatchObject({ includes_chapter_marks: 1 });
  });

  it("looks for a missing file again at once", async () => {
    const context = await setUp();
    const { service, detector } = context;
    const { stamp } = detector;
    detector.stamp = { fileSize: null, fileModifiedAt: null };
    await service.request("d");
    await context.left("d", { state: "unchecked", tries: 0 });
    detector.stamp = stamp;

    await service.requestMany(LIBRARY, false);
    expect(await context.checkedSince(0)).toContain("d");
  });

  it("lets a check at once go first while a large library is still being asked for", async () => {
    const context = await setUp();
    const { service, db } = context;
    const ids = Array.from({ length: 1_500 }, (_, index) => `many-${index}`);
    await insertTitledItems(db, ids);
    let turns = 0;
    let isAsked = false;
    const count = () => {
      turns += 1;
      if (!isAsked) setImmediate(count);
    };
    setImmediate(count);

    const asked = service.requestMany(LIBRARY, false).finally(() => {
      isAsked = true;
    });
    // Not waited for by the clock, which could be longer than the asking takes.
    while (context.detector.started.length === 0) await yieldToEventLoop();
    const first = await context.started(1);
    expect(isAsked).toBe(false);
    await service.request("many-1499");
    first.resolve(FOUND);
    expect((await context.started(2)).path).toBe(pathOf("many-1499"));
    await expect(asked).resolves.toBe(1_504);
    // One before each of four chunks of files.
    expect(turns).toBeGreaterThanOrEqual(4);
    await service.shutdown();
  });
});

describe("BreakScanService, asked for many files whose chapters nobody read", () => {
  it("never decodes one whose marks turn out to be enough, also after a restart", async () => {
    for (const isRestarted of [false, true]) {
      const context = await setUp();
      const { service, detector } = context;
      detector.chapters.set(pathOf("b"), TWO_MARKS);
      await service.pause();
      await expect(service.requestMany(COLLECTION, false)).resolves.toBe(2);
      let running = service;
      if (isRestarted) {
        await service.shutdown();
        running = context.boot();
        await running.load();
      }
      await running.resume();
      expect(await context.checkedSince(0)).toEqual(["a"]);
      expect(detector.chapterReads).toEqual([pathOf("a"), pathOf("b")]);
      await running.shutdown();
    }
  });

  it.each([
    ["included", COLLECTION, true],
    ["picked", picked("a", "b"), false],
  ])(
    "decodes one that was %s, also when asked for again without",
    async (_, files, isIncluded) => {
      const context = await setUp();
      const { service, detector } = context;
      detector.chapters.set(pathOf("b"), TWO_MARKS);
      await service.pause();
      await service.requestMany(files, isIncluded);
      await service.requestMany(COLLECTION, false);
      await service.resume();
      expect(await context.checkedSince(0)).toEqual(["a", "b"]);
    },
  );
});

describe("BreakScanService, asked for many files that failed twice", () => {
  it.each([
    ["picked", picked("d")],
    ["in the library", LIBRARY],
  ])(
    "decodes one that was %s, and ends when it fails twice again",
    async (_, files) => {
      const context = await setUp();
      const { service, detector } = context;
      for (const id of ["a", "b", "c"]) await context.check(id, "found");
      await context.check("d", "failed twice");
      const count = detector.started.length;

      await expect(service.requestMany(files, false)).resolves.toBe(1);
      (await context.started(count + 1)).reject(failure());
      await context.left("d", { state: "failed", tries: 1 });
      expect(await context.requested()).toEqual(["d"]);
      await context.passAnHour();
      (await context.started(count + 2)).reject(failure());
      await context.left("d", { state: "failed", tries: 2 });
      expect(await context.requested()).toEqual([]);
    },
  );
});

describe("endNeedlessRequests, as something changes meanwhile", () => {
  type Transaction = Parameters<typeof storeRequests>[0];

  /** Stores an earlier request for "d" whose turn a pause holds up. */
  async function setUpNeedless(why: "failed twice" | "uses its marks") {
    const context = await setUp();
    const { service, db, clock } = context;
    if (why === "failed twice") await context.check("d", "failed twice");
    else await context.readChapters("d", TWO_MARKS);
    await service.pause();
    await db
      .insertInto("media_break_requests")
      .values({
        media_item_id: "d",
        goes_first: 0,
        runs_while_paused: 0,
        includes_chapter_marks: 0,
        requested_at: clock.now(),
      })
      .execute();
    return context;
  }

  /**
   * Ends that request while `write` commits between the first read and the
   * delete, expects one to be left, and gives what is decoded after a resume.
   */
  async function endDuring(
    { db, service, ...context }: Awaited<ReturnType<typeof setUp>>,
    write: (trx: Transaction) => Promise<unknown>,
  ) {
    const row = await db
      .selectFrom("media_items as items")
      .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
      .select([
        "items.id",
        "items.probed_file_size",
        "items.probed_file_modified_at",
        "items.effective_clip_type",
        ...CHECK_COLUMNS,
      ])
      .where("items.id", "=", "d")
      .executeTakeFirstOrThrow();
    // One connection serves in turn: the read, this write, then the delete.
    const ended = endNeedlessRequests(db, [
      { ...row, includes_chapter_marks: 0 },
    ]);
    await runImmediateTransaction(db, write);
    await expect(ended).resolves.toBe(true);
    expect(await context.requested()).toEqual(["d"]);
    const count = context.checked().length;
    await service.resume();
    return context.checkedSince(count);
  }

  it("ends it when nothing does", async () => {
    for (const why of ["failed twice", "uses its marks"] as const) {
      const context = await setUpNeedless(why);
      const count = context.checked().length;
      await context.service.resume();
      expect(await context.checkedSince(count)).toEqual([]);
    }
  });

  it("keeps one for many files that gave the file its tries back", async () => {
    const context = await setUpNeedless("failed twice");
    const checked = await endDuring(context, (trx) =>
      storeRequests(trx, ["d"], false, context.clock.now()),
    );
    expect(checked).toEqual(["d"]);
  });

  it.each(["failed twice", "uses its marks"] as const)(
    "keeps a move of a file that %s and is cataloged anew",
    async (why) => {
      const context = await setUpNeedless(why);
      const replaced = { fileSize: 900, fileModifiedAt: 1_600 };
      context.detector.stamps.set(pathOf("d"), replaced);

      const checked = await endDuring(context, async (trx) => {
        await trx
          .updateTable("media_items")
          .set({ probed_file_size: replaced.fileSize })
          .where("id", "=", "d")
          .execute();
        await trx
          .deleteFrom("media_chapters")
          .where("media_item_id", "=", "d")
          .execute();
        const waiting = { isChannelShow: false, usesChapterMarks: false };
        const now = context.clock.now();
        await expect(storeCheckNext(trx, "d", waiting, now)).resolves.toBe(
          "requested",
        );
      });
      expect(checked).toEqual(["d"]);
    },
  );
});
