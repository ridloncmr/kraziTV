import { afterEach, describe, expect, it, vi } from "vitest";

import { RecordingCollectionMaintenance } from "../../testing/recording-collection-maintenance.js";
import { CatalogRemovalService } from "../../catalog-removal/catalog-removal-service.js";
import type { ImmediateTransactionHooks } from "../../database/writes/immediate-transaction.js";
import { ScheduleService } from "../../schedules/schedule-service.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  rootFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { seedEpisodes } from "../../testing/collection-fixtures.js";
import { manualClock } from "../../testing/manual-clock.js";
import { ManualTimers } from "../../testing/manual-timers.js";
import {
  itemId,
  setupEnrichmentScan,
  scanToEnd,
  waitForScanEnd,
} from "../../testing/enrichment-scan.js";
import { correctionRow } from "../../testing/metadata-match-fixtures.js";
import { recordingLog } from "../../testing/recording-log.js";
import { flushMicrotasks } from "../../testing/flush-microtasks.js";
import { SCAN_FIREFLY } from "../../testing/scan-metadata.js";
import { createBarrier } from "../../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { exclusionChange } from "../exclusions/exclusion-change.js";
import { deletionChange } from "../persistence/delete-collection.js";
import { MediaCollectionRepository } from "../persistence/media-collection-repository.js";
import { CollectionMaintenance } from "./collection-maintenance.js";
import { conversionChange } from "./conversion-change.js";
import { insertCollectionAssignment } from "../../testing/schedule-fixtures.js";

afterEach(cleanUpTestEnvironment);

const OFFICE = { kind: "series", tmdbId: 2316 } as const;

/**
 * Catalogs two Office episodes, creates an automatic collection of them and
 * a manual snapshot of the same episodes, and builds the real service over
 * a manual clock. `failNextPass` makes the next pass's transaction throw,
 * and `beforePass` holds each pass before its transaction begins.
 */
async function setup(options: { beforePass?: () => Promise<void> } = {}) {
  const { db } = await openTestDatabase();
  await seedEpisodes(db, [
    ["e1", 1, 1],
    ["e2", 1, 2],
  ]);
  const clock = manualClock(FIXTURE_TIME);
  const failure: { next?: Error } = {};
  const transactionHooks: ImmediateTransactionHooks = {
    afterBegin: () => {
      const error = failure.next;
      failure.next = undefined;
      if (error !== undefined) throw error;
    },
  };
  const schedules = new ScheduleService(db, {
    now: clock.now,
    transactionHooks,
  });
  const log = recordingLog();
  const maintenance = new CollectionMaintenance({
    db,
    schedules,
    log,
    hooks: { beforePass: options.beforePass },
  });
  const collections = new MediaCollectionRepository(db, { now: clock.now });
  const office = await collections.createAutomatic("The Office", OFFICE);
  const created = await collections.create("Snapshot", ["e1", "e2"]);
  if (created.kind !== "created") throw new Error("snapshot not created");
  return {
    db,
    clock,
    schedules,
    log,
    maintenance,
    collections,
    office: office.id,
    snapshot: created.collection.id,
    failNextPass: (error: Error) => (failure.next = error),
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;

// Reads a collection's member IDs in position order.
async function memberIds({ collections }: Setup, id: string) {
  return (await collections.listMembers(id))?.map((m) => m.mediaItemId);
}

// Puts the Office collection on the fixture channel and generates its schedule.
async function airOffice(context: Setup) {
  const { db, schedules, office, log } = context;
  await db.insertInto("channels").values(channelFixture).execute();
  await insertCollectionAssignment(db, { mediaCollectionId: office });
  await schedules.ensureCoverage(channelFixture.id, log);
}

// Reads a collection's maintenance diagnostics.
function diagnostics({ db }: Setup, id: string) {
  return db
    .selectFrom("media_collections")
    .select(["maintained_at", "maintenance_error"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
}

// Reads the fixture channel's schedule revision.
async function revision({ db }: Pick<Setup, "db">) {
  const state = await db
    .selectFrom("channel_schedule_states")
    .select("schedule_revision")
    .executeTakeFirstOrThrow();
  return state.schedule_revision;
}

describe("CollectionMaintenance", () => {
  it("adds a newly matched episode and drops one that left the series, never touching a manual collection", async () => {
    const context = await setup();
    await seedEpisodes(context.db, [["e3", 1, 3]], { withRoot: false });
    await context.db
      .updateTable("content_facts")
      .set({ series_tmdb_id: 8592 })
      .where("media_item_id", "=", "e1")
      .execute();

    await context.maintenance.request();

    expect(await memberIds(context, context.office)).toEqual(["e2", "e3"]);
    expect(await memberIds(context, context.snapshot)).toEqual(["e1", "e2"]);
  });

  it("reorders after a season correction while the airing episode keeps airing", async () => {
    const context = await setup();
    await airOffice(context);
    const airing = await entryAt(context, FIXTURE_TIME);
    context.clock.advance(60_000);
    await context.db
      .insertInto("metadata_corrections")
      .values(correctionRow("e1", { season_number: 2 }))
      .execute();
    const before = await revision(context);

    await context.maintenance.request();

    expect(await memberIds(context, context.office)).toEqual(["e2", "e1"]);
    expect(airing.media_item_id).toBe("e1");
    expect(await entryAt(context, context.clock.now())).toEqual(airing);
    expect(await revision(context)).toBe(before + 1);
  });

  it("leaves every schedule revision unchanged when nothing changed", async () => {
    const context = await setup();
    await airOffice(context);
    const before = await revision(context);

    await context.maintenance.request();
    await context.maintenance.request();

    expect(await revision(context)).toBe(before);
    expect(await diagnostics(context, context.office)).toEqual({
      maintained_at: FIXTURE_TIME,
      maintenance_error: null,
    });
  });

  it("runs one more pass for a request made while a pass runs, and coalesces the rest", async () => {
    const barrier = createBarrier();
    let passes = 0;
    const context = await setup({
      beforePass: async () => {
        passes += 1;
        if (passes === 1) await barrier.wait();
      },
    });

    const first = context.maintenance.request();
    await barrier.reached;
    await seedEpisodes(context.db, [["e3", 1, 3]], { withRoot: false });
    const second = context.maintenance.request();
    const third = context.maintenance.request();
    barrier.release();
    await Promise.all([first, second, third]);

    expect(passes).toBe(2);
    expect(await memberIds(context, context.office)).toEqual([
      "e1",
      "e2",
      "e3",
    ]);
  });

  it("does not recreate a collection deleted while a pass waited to run", async () => {
    const barrier = createBarrier();
    const context = await setup({ beforePass: () => barrier.wait() });

    const pass = context.maintenance.request();
    await barrier.reached;
    await context.schedules.applyInputChange(
      context.log,
      "collection_deleted",
      deletionChange(context.office),
    );
    barrier.release();
    await pass;

    expect(await context.collections.findById(context.office)).toBeUndefined();
    await expect(
      context.db
        .selectFrom("media_collection_items")
        .select("media_item_id")
        .where("media_collection_id", "=", context.office)
        .execute(),
    ).resolves.toEqual([]);
  });

  it("does not re-add an item removed from the catalog while a pass waited to run", async () => {
    const barrier = createBarrier();
    const context = await setup({ beforePass: () => barrier.wait() });
    const removals = new CatalogRemovalService(context.db, {
      schedules: context.schedules,
      isScanning: () => false,
      collections: new RecordingCollectionMaintenance(),
      breakScans: { stopRemoved: () => {} },
      timers: new ManualTimers(),
    });

    const pass = context.maintenance.request();
    await barrier.reached;
    await removals.remove(
      {
        target: { mediaItemIds: ["e1"] },
        airing: "finish",
        allowUnschedulable: false,
      },
      context.log,
    );
    barrier.release();
    await pass;

    expect(await memberIds(context, context.office)).toEqual(["e2"]);
  });

  it("does not undo an exclusion committed while a pass waited to run", async () => {
    const barrier = createBarrier();
    const context = await setup({ beforePass: () => barrier.wait() });

    const pass = context.maintenance.request();
    await barrier.reached;
    await context.schedules.applyInputChange(
      context.log,
      "membership_changed",
      exclusionChange(context.office, "e1", true),
    );
    barrier.release();
    await pass;

    expect(await memberIds(context, context.office)).toEqual(["e2"]);
  });

  it("keeps a scan's commit out of a running pass, then adds what the scan found", async () => {
    const [file1, file2, file3] = [1, 2, 3].map(
      (episode) => `Firefly/Season 1/s01e0${episode}.mkv`,
    ) as [string, string, string];
    const files = [file1, file2];
    let afterBegin: ImmediateTransactionHooks["afterBegin"];
    const context = await setupEnrichmentScan({
      files,
      maintenance: { request: () => maintenance.request() },
    });
    const maintenance: CollectionMaintenance = new CollectionMaintenance({
      db: context.db,
      schedules: new ScheduleService(context.db, {
        now: () => FIXTURE_TIME,
        transactionHooks: { afterBegin: () => afterBegin?.() },
      }),
      log: recordingLog(),
    });
    const { db, scanner, tmdb } = context;
    tmdb.series.push(SCAN_FIREFLY);
    await scanToEnd(context);
    const e1 = await itemId(context, file1);
    const e2 = await itemId(context, file2);
    const collections = new MediaCollectionRepository(db);
    const { id } = await collections.createAutomatic("Firefly", {
      kind: "series",
      tmdbId: SCAN_FIREFLY.id,
    });
    const members = async () =>
      (await collections.listMembers(id))?.map((m) => m.mediaItemId);
    // Gives the running pass a membership to write.
    await db
      .insertInto("metadata_corrections")
      .values(correctionRow(e1, { season_number: 2 }))
      .execute();

    // The scan has read all it needs and waits for TMDB.
    files.push(file3);
    const lookup = createBarrier();
    tmdb.nextCallBarrier = lookup;
    await scanner.start(rootFixture.id);
    await lookup.reached;
    // The pass holds write authority and has read nothing yet.
    const passBegun = createBarrier();
    afterBegin = () => {
      afterBegin = undefined;
      return passBegun.wait();
    };
    const pass = maintenance.request();
    await passBegun.reached;
    lookup.release();
    await vi.waitFor(() =>
      expect(scanner.status(rootFixture.id)?.phase).toBe("committing"),
    );
    // Queued behind the commit, and ahead of the pass the scan asks for.
    const afterCommit = members();
    passBegun.release();

    await pass;
    await expect(afterCommit).resolves.toEqual([e2, e1]);
    await expect(waitForScanEnd(context)).resolves.toMatchObject({
      phase: "completed",
    });
    const e3 = await itemId(context, file3);
    await expect(members()).resolves.toEqual([e2, e3, e1]);
  });

  it("does not rewrite a collection converted to manual while a pass waited to run", async () => {
    const barrier = createBarrier();
    const context = await setup({ beforePass: () => barrier.wait() });
    await seedEpisodes(context.db, [["e3", 1, 3]], { withRoot: false });

    const pass = context.maintenance.request();
    await barrier.reached;
    await context.schedules.applyInputChange(
      context.log,
      "collection_converted",
      conversionChange(context.office),
    );
    barrier.release();
    await pass;

    expect(await memberIds(context, context.office)).toEqual(["e1", "e2"]);
    expect(await diagnostics(context, context.office)).toEqual({
      maintained_at: null,
      maintenance_error: null,
    });
  });

  it("logs and records a failed pass without throwing, and the next pass converges", async () => {
    const context = await setup();
    await seedEpisodes(context.db, [["e3", 1, 3]], { withRoot: false });
    context.failNextPass(new Error("disk I/O error"));

    await expect(context.maintenance.request()).resolves.toBeUndefined();

    expect(await memberIds(context, context.office)).toEqual(["e1", "e2"]);
    expect(await diagnostics(context, context.office)).toEqual({
      maintained_at: FIXTURE_TIME,
      maintenance_error: "disk I/O error",
    });
    expect(context.log.lines).toContainEqual(
      expect.objectContaining({
        level: "error",
        message: "Collection maintenance failed",
      }),
    );

    context.clock.advance(1_000);
    await context.maintenance.request();

    expect(await memberIds(context, context.office)).toEqual([
      "e1",
      "e2",
      "e3",
    ]);
    expect(await diagnostics(context, context.office)).toEqual({
      maintained_at: FIXTURE_TIME + 1_000,
      maintenance_error: null,
    });
  });

  it("records an unreadable criterion on its own collection and still maintains the others", async () => {
    const context = await setup();
    await context.db
      .insertInto("media_collections")
      .values({
        ...collectionFixture,
        maintenance_mode: "automatic",
        criterion: '{"kind":"actor","name":"Steve Carell"}',
      })
      .execute();
    await seedEpisodes(context.db, [["e3", 1, 3]], { withRoot: false });

    await context.maintenance.request();

    expect(await memberIds(context, context.office)).toEqual([
      "e1",
      "e2",
      "e3",
    ]);
    expect(
      (await diagnostics(context, collectionFixture.id)).maintenance_error,
    ).toMatch(/criterion/i);
  });

  it("lets a running pass finish at shutdown, settling waiting requests without another pass", async () => {
    const barrier = createBarrier();
    let passes = 0;
    const context = await setup({
      beforePass: async () => {
        passes += 1;
        await barrier.wait();
      },
    });

    const running = context.maintenance.request();
    await barrier.reached;
    const waiting = context.maintenance.request();
    const stopped = context.maintenance.shutdown();
    let stoppedEarly = false;
    void stopped.then(() => (stoppedEarly = true));
    await flushMicrotasks(10);
    expect(stoppedEarly).toBe(false);
    barrier.release();
    await Promise.all([running, waiting, stopped]);

    expect(passes).toBe(1);
  });

  it("runs no pass once shut down, and a later request settles at once", async () => {
    const context = await setup();
    await seedEpisodes(context.db, [["e3", 1, 3]], { withRoot: false });

    await context.maintenance.shutdown();
    await context.maintenance.request();

    expect(await memberIds(context, context.office)).toEqual(["e1", "e2"]);
  });
});

// Reads the fixture channel's entry airing at `time`.
function entryAt({ db }: Setup, time: number) {
  return db
    .selectFrom("schedule_entries")
    .selectAll()
    .where("channel_id", "=", channelFixture.id)
    .where("starts_at", "<=", time)
    .where("ends_at", ">", time)
    .executeTakeFirstOrThrow();
}

describe("CollectionMaintenance: metadata playback orders", () => {
  /**
   * Catalogs three two-hour Office episodes in a manual collection saved as
   * e3, e1, e2, with no automatic collection, and plays it on the fixture
   * channel in `playbackMode`. E1 airs at the clock's time.
   */
  async function orderedChannel(playbackMode: "episode" | "chronological") {
    const { db } = await openTestDatabase();
    await seedEpisodes(db, [
      ["e1", 1, 1],
      ["e2", 1, 2],
      ["e3", 1, 3],
    ]);
    const clock = manualClock(FIXTURE_TIME);
    const schedules = new ScheduleService(db, { now: clock.now });
    const log = recordingLog();
    const maintenance = new CollectionMaintenance({ db, schedules, log });
    const created = await new MediaCollectionRepository(db, {
      now: clock.now,
    }).create("Office", ["e3", "e1", "e2"]);
    if (created.kind !== "created") throw new Error("collection not created");
    await db.insertInto("channels").values(channelFixture).execute();
    await insertCollectionAssignment(db, {
      mediaCollectionId: created.collection.id,
      playbackMode,
    });
    await schedules.ensureCoverage(channelFixture.id, log);
    clock.set(FIXTURE_TIME + 60_000);
    log.lines.splice(0);
    return {
      db,
      log,
      maintenance,
      schedules,
      collectionId: created.collection.id,
    };
  }

  // Reads the fixture channel's first `count` entries as [id, item].
  async function firstEntries(db: Setup["db"], count: number) {
    const rows = await db
      .selectFrom("schedule_entries")
      .select(["id", "media_item_id"])
      .orderBy("sequence_number")
      .execute();
    return rows.slice(0, count).map((row) => [row.id, row.media_item_id]);
  }

  it("regenerates after the airing entry when a correction changes episode order, with no automatic collection", async () => {
    const { db, log, maintenance } = await orderedChannel("episode");
    const [airing] = await firstEntries(db, 1);
    expect(airing?.[1]).toBe("e1");
    const before = await revision({ db });
    // E2 moves to season 2, so e3 now follows the airing e1.
    await db
      .insertInto("metadata_corrections")
      .values(correctionRow("e2", { season_number: 2 }))
      .execute();

    await maintenance.request();

    const after = await firstEntries(db, 3);
    expect(after[0]).toEqual(airing);
    expect(after.slice(1).map(([, item]) => item)).toEqual(["e3", "e2"]);
    expect(await revision({ db })).toBe(before + 1);
    expect(log.lines).toContainEqual(
      expect.objectContaining({
        level: "info",
        fields: expect.objectContaining({ reason: "ordering_changed" }),
      }),
    );
  });

  it("regenerates nothing when a correction leaves the episode order alone", async () => {
    const { db, log, maintenance } = await orderedChannel("episode");
    const before = await firstEntries(db, 5);
    await db
      .insertInto("metadata_corrections")
      .values(correctionRow("e2", { title: "Diversity Day" }))
      .execute();

    await maintenance.request();
    // A second pass finds the order it recorded the first time.
    await maintenance.request();

    await expect(firstEntries(db, 5)).resolves.toEqual(before);
    expect(log.lines).toEqual([]);
  });

  it("works out each mode's own order when channels play one collection in different ones", async () => {
    const { db, log, maintenance, schedules, collectionId } =
      await orderedChannel("episode");
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "z-release", number: "9", name: "Z" })
      .execute();
    await insertCollectionAssignment(db, {
      id: "z-assignment",
      channelId: "z-release",
      mediaCollectionId: collectionId,
      playbackMode: "release",
    });
    await schedules.ensureCoverage("z-release", log);
    log.lines.splice(0);

    await maintenance.request();

    // Nothing changed, so each order still is the one its channel recorded.
    expect(log.lines).toEqual([]);
  });

  it("settles a disabled channel's changed order in one pass, so later passes do nothing", async () => {
    const { db, log, maintenance } = await orderedChannel("episode");
    await db.updateTable("channels").set({ enabled: 0 }).execute();
    await db
      .insertInto("metadata_corrections")
      .values(correctionRow("e2", { season_number: 2 }))
      .execute();

    await maintenance.request();
    const settled = await revision({ db });
    log.lines.splice(0);
    await maintenance.request();

    // Generation skips a disabled channel, so the pass records the order.
    expect(await revision({ db })).toBe(settled);
    expect(log.lines).toEqual([]);
  });

  it("never regenerates a collection-order channel on a metadata write", async () => {
    const { db, log, maintenance } = await orderedChannel("chronological");
    const before = await revision({ db });
    await db
      .insertInto("metadata_corrections")
      .values(correctionRow("e2", { season_number: 2 }))
      .execute();

    await maintenance.request();

    expect(await revision({ db })).toBe(before);
    expect(log.lines).toEqual([]);
  });
});
