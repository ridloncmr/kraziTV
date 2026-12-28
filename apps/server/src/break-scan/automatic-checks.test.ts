import { MediaProbeError } from "@krazitv/media";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import { removeFromCatalog } from "../catalog-removal/writes/remove-from-catalog.js";
import {
  FADE,
  FOUND,
  MARK,
  MINUTE,
  setUpBreakScans,
} from "../testing/break-scan-setup.js";
import {
  animeRootFixture,
  collectionFixture,
  FIXTURE_TIME,
  itemFixtureAt,
  titledItemFixture,
} from "../testing/catalog-fixtures.js";
import {
  assignmentFixture,
  assignmentMemberFixture,
  channelFixture,
} from "../testing/channel-fixtures.js";
import { ControlledBreakDetector } from "../testing/controlled-break-detector.js";
import { flushMicrotasks } from "../testing/flush-microtasks.js";
import {
  insertCollectionAssignment,
  insertScheduleEntries,
} from "../testing/schedule-fixtures.js";
import { cleanUpTestEnvironment } from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const HOUR = 60 * MINUTE;
const STAMP = { probed_file_size: 700, probed_file_modified_at: 1_600 };
/** Enough on their own in the fixture's two-hour file. */
const TWO_MARKS = [MARK, { startMs: 80 * MINUTE, title: "Act Three" }];

/**
 * Starts the break scan setup with a channel that has commercials, one
 * assignment playing a collection of "a" and "b", and items "c" and "d" that no
 * channel plays.
 */
async function setUpChannel(maxRunning = 1) {
  const context = await setUpBreakScans({
    maxRunning,
    channelIds: [channelFixture.id],
  });
  const { db, detector, breaks, clock, service } = context;
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_collections").values(collectionFixture).execute();
  await db
    .insertInto("media_items")
    .values(["c", "d"].map((id) => titledItemFixture(id, STAMP)))
    .execute();
  await insertCollectionAssignment(db);
  let members = 0;
  /** Adds an item to the end of the collection the channel plays. */
  const addToChannel = (id: string) =>
    db
      .insertInto("media_collection_items")
      .values({
        media_collection_id: collectionFixture.id,
        media_item_id: id,
        position: members++,
        created_at: FIXTURE_TIME,
      })
      .execute();
  await addToChannel("a");
  await addToChannel("b");
  let entries = 0;
  /** Schedules an item on a channel, hours from the fixture time. */
  const airs = (id: string, hours: number, channelId = channelFixture.id) =>
    insertScheduleEntries(db, [
      {
        mediaItemId: id,
        channelId,
        startsAt: FIXTURE_TIME + hours * HOUR,
        endsAt: FIXTURE_TIME + (hours + 1) * HOUR,
        sequenceNumber: entries++,
      },
    ]);
  const setItem = (id: string, values: object) =>
    db.updateTable("media_items").set(values).where("id", "=", id).execute();
  /**
   * Settles every check as it starts until none is under way and the catalog
   * has none left to start, so no wait has to guess when that is.
   */
  const checkAll = async () => {
    let settled = 0;
    await vi.waitFor(
      async () => {
        const started = detector.started.slice(settled);
        settled += started.length;
        for (const check of started) check.resolve(FOUND);
        const left = await breaks.findFilesLeft(
          [channelFixture.id],
          clock.now(),
        );
        expect(left).toEqual([]);
        await expect(breaks.findNextRequested([])).resolves.toBeUndefined();
        const items = await db.selectFrom("media_items").select("id").execute();
        for (const { id } of items) {
          expect((await service.read(id))?.request).toBeNull();
        }
      },
      { timeout: 4_000 },
    );
  };
  /** The items checked so far, in order. */
  const checked = () => detector.started.map(({ path }) => idOf(path));
  return { ...context, addToChannel, airs, setItem, checkAll, checked };
}

/** The fixture item a path belongs to. */
function idOf(path: string): string {
  return path.replace(/^.*\/|\.mkv$/g, "");
}

describe("BreakScanService, unasked", () => {
  it("checks a channel's shows, soonest to air first and then the rest, and no others", async () => {
    const context = await setUpChannel();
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
    const context = await setUpChannel();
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
    const context = await setUpChannel();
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
    const context = await setUpChannel();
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

  it("checks a file again once the catalog knows the state it did not know at its check", async () => {
    const context = await setUpChannel();
    const { service, setItem } = context;
    await setItem("b", { status: "missing" });
    const unknown = { probed_file_size: null, probed_file_modified_at: null };
    await setItem("a", unknown);
    service.lookAgain();
    await context.checkAll();
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["a"]);

    await setItem("a", STAMP);
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "a"]);
  });

  it("relies on the marks alone once a file checked in an unknown state is cataloged with one", async () => {
    const context = await setUpChannel();
    const { service, setItem } = context;
    await setItem("a", { probed_file_size: null });
    await context.readChapters("a", TWO_MARKS);
    await service.request("a");
    (await context.started(1)).resolve(FOUND);
    await expect(context.settled("a")).resolves.toMatchObject({
      usesChapterMarks: false,
    });

    await setItem("a", STAMP);
    await expect(service.read("a")).resolves.toMatchObject({
      usesChapterMarks: true,
      breakPoints: TWO_MARKS.map((chapter) => ({ chapter })),
    });
    service.lookAgain();
    await context.checkAll();
    expect(context.checked()).toEqual(["a", "b"]);

    // Even after a later check fails, which stores the state now known.
    await service.request("a");
    (await context.started(3)).reject(new TypeError("a bug"));
    await vi.waitFor(async () =>
      expect(await service.read("a")).toMatchObject({
        state: "failed",
        request: null,
        usesChapterMarks: true,
      }),
    );
  });

  it("skips a file with enough chapter marks, and checks it when asked", async () => {
    const context = await setUpChannel();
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
    const context = await setUpChannel();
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
    const context = await setUpChannel();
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

  it("records a file whose chapters cannot be read as failed, without decoding it", async () => {
    const context = await setUpChannel();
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
    const context = await setUpChannel();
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

  it("follows a change to the channel's shows and to the schedule", async () => {
    const context = await setUpChannel();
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

  it("runs as many as it may at once, never the same file twice", async () => {
    const context = await setUpChannel(2);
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
    const context = await setUpChannel();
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
    const context = await setUpChannel(2);
    const { service, addToChannel } = context;
    await addToChannel("c");
    await addToChannel("d");
    service.lookAgain();
    (await context.started(2)).resolve(FOUND);
    const third = await context.started(3);
    await service.shutdown();
    expect(third.stop.signal.aborted).toBe(true);
    await expect(context.scanRows()).resolves.toMatchObject([
      { media_item_id: "b", state: "checked" },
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
    const context = await setUpChannel(2);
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
