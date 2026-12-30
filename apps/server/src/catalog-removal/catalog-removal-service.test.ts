import { dirname } from "node:path";

import type { Kysely, RootOperationNode } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { RecordingCollectionMaintenance } from "../testing/recording-collection-maintenance.js";
import {
  collectionFixture,
  FIXTURE_TIME,
  insertTitledItems,
  rootFixture,
} from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { holdWriteAuthority } from "../testing/hold-write-authority.js";
import { manualClock } from "../testing/manual-clock.js";
import { ManualTimers } from "../testing/manual-timers.js";
import { countQueries } from "../testing/query-counter.js";
import { sequentialIds } from "../testing/record-sources.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  insertCollectionAssignment,
  seedScheduleScenario,
} from "../testing/schedule-fixtures.js";
import { createBarrier } from "../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../testing/test-environment.js";
import { insertMembers } from "../media-collections/persistence/collection-rows.js";
import { ScheduleService } from "../schedules/schedule-service.js";
import { CatalogRemovalService } from "./catalog-removal-service.js";
import type { CatalogRemovalTarget } from "./contracts.js";

afterEach(cleanUpTestEnvironment);

// Seeds a channel whose block plays item-001 directly, and a service whose
// scanner reports the fixture root as scanning.
async function setup() {
  const { db } = await openTestDatabase();
  await seedScheduleScenario(db, {
    items: [{ durationMs: 60_000 }, { durationMs: 60_000 }],
    source: "media_item",
  });
  const schedules = new ScheduleService(db, {
    now: manualClock(FIXTURE_TIME).now,
    createId: sequentialIds("entry"),
  });
  const removals = new CatalogRemovalService(db, {
    schedules,
    isScanning: (rootId) => rootId === rootFixture.id,
    collections: new RecordingCollectionMaintenance(),
    breakScans: { stopRemoved: () => {} },
    timers: new ManualTimers(),
  });
  return { db, removals };
}

describe("CatalogRemovalService follow-ups", () => {
  it("asks for a collection maintenance pass and stops break checks after a removal commits, never after a refusal", async () => {
    const { db } = await openTestDatabase();
    await seedScheduleScenario(db, {
      items: [{ durationMs: 60_000 }, { durationMs: 60_000 }],
      source: "media_item",
    });
    const collections = new RecordingCollectionMaintenance();
    const stopped: CatalogRemovalTarget[] = [];
    const removals = new CatalogRemovalService(db, {
      schedules: new ScheduleService(db, {
        now: manualClock(FIXTURE_TIME).now,
      }),
      isScanning: () => false,
      collections,
      breakScans: { stopRemoved: (removed) => void stopped.push(removed) },
      timers: new ManualTimers(),
    });
    const remove = (mediaItemIds: string[]) =>
      removals.remove(
        {
          target: { mediaItemIds },
          airing: "finish",
          allowUnschedulable: false,
        },
        recordingLog(),
      );

    await expect(remove(["unknown"])).resolves.toMatchObject({
      kind: "unknown_media_items",
    });
    expect(collections.requests).toBe(0);
    expect(stopped).toEqual([]);
    await expect(remove(["item-002"])).resolves.toMatchObject({
      kind: "removed",
    });
    expect(collections.requests).toBe(1);
    expect(stopped).toEqual([{ mediaItemIds: ["item-002"] }]);
  });
});

describe("CatalogRemovalService purge after a removal", () => {
  // The wait before a purge. A channel has eight seconds to change programs,
  // and no purge may hold it up meanwhile.
  const WAIT_MS = 10_000;

  // Catalogs item-001 to item-003, none of which a channel plays, with a
  // service whose purge waits on manual timers. `onClockRead` runs whenever a
  // removal or a purge reads the clock, which it does inside its transaction.
  async function setupPurges(onClockRead: () => void = () => {}) {
    const database = await openTestDatabase();
    const { db } = database;
    await db.insertInto("media_roots").values(rootFixture).execute();
    await insertTitledItems(db, ["item-001", "item-002", "item-003"]);
    const timers = new ManualTimers();
    const removals = new CatalogRemovalService(db, {
      schedules: new ScheduleService(db, {
        now: () => {
          onClockRead();
          return FIXTURE_TIME;
        },
      }),
      isScanning: () => false,
      collections: new RecordingCollectionMaintenance(),
      breakScans: { stopRemoved: () => {} },
      timers,
    });
    const remove = async (mediaItemId: string) => {
      const { kind } = await removals.remove(
        {
          target: { mediaItemIds: [mediaItemId] },
          airing: "finish",
          allowUnschedulable: false,
        },
        recordingLog(),
      );
      return kind;
    };
    return { database, db, timers, removals, remove };
  }

  // Reads the items with a row, removed or not.
  async function storedItems(db: Kysely<DatabaseSchema>) {
    const rows = await db
      .selectFrom("media_items")
      .select("id")
      .orderBy("id")
      .execute();
    return rows.map(({ id }) => id);
  }

  it("follows by itself, once every channel had time to change programs", async () => {
    const { db, timers, remove } = await setupPurges();

    await expect(remove("item-002")).resolves.toBe("removed");

    expect(timers.delays).toEqual([WAIT_MS]);
    await expect(storedItems(db)).resolves.toContain("item-002");
    timers.fire(WAIT_MS);
    await vi.waitFor(async () =>
      expect(await storedItems(db)).toEqual(["item-001", "item-003"]),
    );
  });

  it("waits anew after the last removal, and never while one is at work", async () => {
    const { db, timers, remove } = await setupPurges();
    await remove("item-001");
    const held = await holdWriteAuthority(db);

    // Neither gets the database yet, so the first removal's wait could end now.
    const second = remove("item-002").then(() => timers.delays);
    const third = remove("item-003");
    expect(timers.delays).toEqual([]);
    await held.release();

    await expect(second).resolves.toEqual([]);
    await third;
    expect(timers.delays).toEqual([WAIT_MS]);
    await expect(storedItems(db)).resolves.toHaveLength(3);
  });

  it("still follows an earlier removal when a later one is refused or fails", async () => {
    let failing = false;
    const { timers, remove } = await setupPurges(() => {
      if (failing) throw new Error("no clock");
    });
    await remove("item-001");

    await expect(remove("unknown")).resolves.toBe("unknown_media_items");
    expect(timers.delays).toEqual([WAIT_MS]);

    failing = true;
    await expect(remove("item-002")).rejects.toThrow("no clock");
    expect(timers.delays).toEqual([WAIT_MS]);
  });

  it("stops for a removal that starts while it runs, and leaves the rest to the next", async () => {
    const { db, timers, removals, remove } = await setupPurges();
    await remove("item-001");

    timers.fire(WAIT_MS);
    await remove("item-002");
    expect(timers.delays).toEqual([WAIT_MS]);
    // Waits for the purge that was running, which had not begun to delete.
    await removals.shutdown();

    await expect(storedItems(db)).resolves.toHaveLength(3);
    await removals.purge(recordingLog());
    await expect(storedItems(db)).resolves.toEqual(["item-003"]);
  });

  it("starts none once shut down, not even for a removal that ends later", async () => {
    const { timers, removals, remove } = await setupPurges();
    await remove("item-001");
    await removals.shutdown();
    expect(timers.delays).toEqual([]);

    await remove("item-002");

    expect(timers.delays).toEqual([]);
  });

  it("finishes the transaction it is in before shutdown ends", async () => {
    const inTransaction = createBarrier();
    let purging = false;
    const { database, timers, removals, remove } = await setupPurges(() => {
      if (purging) void inTransaction.wait();
    });
    await remove("item-001");
    purging = true;
    timers.fire(WAIT_MS);
    await inTransaction.reached;

    await removals.shutdown();
    await database.close();

    const reopened = await openTestDatabase(dirname(database.databasePath));
    await expect(storedItems(reopened.db)).resolves.toEqual([
      "item-002",
      "item-003",
    ]);
  });
});

describe("CatalogRemovalService refusals", () => {
  it("refuses unknown items before a scan of their root", async () => {
    const { removals } = await setup();

    await expect(
      removals.remove(
        {
          target: { mediaItemIds: ["item-001", "unknown"] },
          airing: "finish",
          allowUnschedulable: false,
        },
        recordingLog(),
      ),
    ).resolves.toEqual({
      kind: "unknown_media_items",
      mediaItemIds: ["unknown"],
    });
  });

  it("refuses a scan of an item's root before a block that plays the item", async () => {
    const { db, removals } = await setup();

    await expect(
      removals.remove(
        {
          target: { mediaItemIds: ["item-001"] },
          airing: "finish",
          allowUnschedulable: false,
        },
        recordingLog(),
      ),
    ).resolves.toEqual({ kind: "scan_in_progress" });
    await expect(
      db.selectFrom("media_items").select("removed_at").execute(),
    ).resolves.toEqual([{ removed_at: null }, { removed_at: null }]);
  });
});

describe("CatalogRemovalService preview", () => {
  it("reads each collection once and a few of its rows, however many channels play it", async () => {
    // Previews removing half of 400 files that `channels` channels play.
    const countPreview = async (channels: number) => {
      const { db } = await openTestDatabase();
      await seedScheduleScenario(db, {
        items: Array.from({ length: 400 }, () => ({ durationMs: 60_000 })),
        source: "chronological",
      });
      for (let index = 1; index < channels; index += 1) {
        const id = `channel-${index}`;
        await db
          .insertInto("channels")
          .values({ ...channelFixture, id, number: String(500 + index) })
          .execute();
        await insertCollectionAssignment(db, { id, channelId: id });
      }
      const counted = countQueries(db);
      const removals = new CatalogRemovalService(counted.db, {
        schedules: new ScheduleService(counted.db, {
          now: manualClock(FIXTURE_TIME).now,
        }),
        isScanning: () => false,
        collections: new RecordingCollectionMaintenance(),
        breakScans: { stopRemoved: () => {} },
        timers: new ManualTimers(),
      });
      const mediaItemIds = Array.from(
        { length: 200 },
        (_, index) => `item-${String(index + 1).padStart(3, "0")}`,
      );

      await expect(removals.preview({ mediaItemIds })).resolves.toMatchObject({
        kind: "impact",
        impact: { itemCount: 200, channelsLeftUnschedulable: [] },
      });
      return counted.rows();
    };

    const one = await countPreview(1);
    const ten = await countPreview(10);

    // Each more channel is its own row, its assignment, and that one's member.
    expect(ten - one).toBeLessThan(10 * 10);
  });
});

// Whether a statement of `kind` writes the media items themselves.
function writesItems(
  node: RootOperationNode,
  kind: "UpdateQueryNode" | "DeleteQueryNode",
) {
  if (node.kind !== kind) return false;
  const target = node.kind === "UpdateQueryNode" ? node.table : node.from;
  return JSON.stringify(target).includes('"media_items"');
}

describe("CatalogRemovalService root removal", () => {
  // Seeds one root of `count` items, all members of one collection, and
  // counts the statements removing the root runs, and the most of them that
  // ran without the event loop getting a turn between.
  async function countRootRemoval(count: number) {
    const { db } = await openTestDatabase();
    await db.insertInto("media_roots").values(rootFixture).execute();
    const ids = Array.from({ length: count }, (_, index) => `item-${index}`);
    await insertTitledItems(db, ids);
    await db
      .insertInto("media_collections")
      .values(collectionFixture)
      .execute();
    // One transaction, so the large seed pays for one commit.
    await db
      .transaction()
      .execute((trx) =>
        insertMembers(trx, collectionFixture.id, ids, FIXTURE_TIME),
      );
    let inOneTurn = 0;
    let mostInOneTurn = 0;
    // How many statements marked the items removed, and how many deleted them.
    const itemWrites = { marked: 0, deleted: 0 };
    const counted = countQueries(db, (node) => {
      if (writesItems(node, "UpdateQueryNode")) itemWrites.marked += 1;
      if (writesItems(node, "DeleteQueryNode")) itemWrites.deleted += 1;
      if (inOneTurn === 0) setImmediate(() => (inOneTurn = 0));
      inOneTurn += 1;
      mostInOneTurn = Math.max(mostInOneTurn, inOneTurn);
    });
    const removals = new CatalogRemovalService(counted.db, {
      schedules: new ScheduleService(counted.db, {
        now: manualClock(FIXTURE_TIME).now,
      }),
      isScanning: () => false,
      collections: new RecordingCollectionMaintenance(),
      breakScans: { stopRemoved: () => {} },
      timers: new ManualTimers(),
    });

    const outcome = await removals.remove(
      {
        target: { mediaRootId: rootFixture.id },
        airing: "finish",
        allowUnschedulable: false,
      },
      recordingLog(),
    );

    expect(outcome).toMatchObject({
      kind: "removed",
      removal: { removedItemCount: count },
    });
    await removals.purge(recordingLog());
    await expect(
      db
        .selectFrom("media_items")
        .select((eb) => eb.fn.countAll().as("n"))
        .executeTakeFirst(),
    ).resolves.toEqual({ n: 0 });
    return { statements: counted.count(), mostInOneTurn, itemWrites };
  }

  it("runs the same number of statements for 3,000 items as for 10", async () => {
    const small = await countRootRemoval(10);
    const large = await countRootRemoval(3_000);

    expect(large.statements).toBe(small.statements);
  });

  it("works through 10,000 items in more turns of the event loop, not in longer ones", async () => {
    const small = await countRootRemoval(10);
    const large = await countRootRemoval(10_000);

    expect(large.statements).toBeGreaterThan(small.statements);
    expect(large.statements).toBeLessThan(3 * small.statements);
    expect(large.mostInOneTurn).toBe(small.mostInOneTurn);
    // 4,000 at a time, so no one statement takes long either.
    expect(small.itemWrites).toEqual({ marked: 1, deleted: 1 });
    expect(large.itemWrites).toEqual({ marked: 3, deleted: 3 });
  });
});
