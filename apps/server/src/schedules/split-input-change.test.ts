// CLOCK-015: an input change to many channels never holds the database for all
// of them, and never leaves one on its old schedule.
import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { SCHEDULE_HORIZON_MS } from "@krazitv/krazi-brain";
import { type Kysely, sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { manualClock } from "../testing/manual-clock.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  insertCollectionAssignment,
  readScheduleEntries,
  seedScheduleScenario,
} from "../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  openTestDatabase,
} from "../testing/test-environment.js";
import type { ScheduleInputChange } from "./contracts.js";
import { ScheduleService } from "./schedule-service.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const T0 = FIXTURE_TIME;
const FIRST = channelFixture.id;
const CHANNELS = [FIRST, "second", "third"];

/**
 * Schedules three channels that play one collection of three episodes, then
 * moves ten minutes on. The service has no time for a second channel in a
 * change's own transaction, and counts its transactions.
 */
async function setup(entriesPerTransaction?: number) {
  const dataDirectory = await createTemporaryDirectory();
  const { db } = await openTestDatabase(dataDirectory);
  await seedScheduleScenario(db, {
    items: [22, 23, 24].map((minutes) => ({ durationMs: minutes * MINUTE })),
    source: "chronological",
  });
  for (const [index, id] of CHANNELS.slice(1).entries()) {
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id, number: String(index + 2), name: id })
      .execute();
    await insertCollectionAssignment(db, { id: `${id}-show`, channelId: id });
  }
  const clock = manualClock(T0);
  const transactions = { count: 0 };
  const service = new ScheduleService(db, {
    now: clock.now,
    inputChangeMs: 0,
    entriesPerTransaction,
    transactionHooks: {
      afterBegin: () => {
        transactions.count += 1;
      },
    },
  });
  const log = recordingLog();
  await service.ensureAllEnabled(log);
  clock.set(T0 + 10 * MINUTE);
  transactions.count = 0;
  return { dataDirectory, db, clock, service, transactions, log };
}

/** Takes the second episode out of the collection, which every channel plays. */
const dropSecondEpisode =
  (
    interruptedChannelIds: string[] = [],
  ): ScheduleInputChange<{ kind: "dropped" }> =>
  async (trx) => {
    await trx
      .deleteFrom("media_collection_items")
      .where("media_item_id", "=", "item-002")
      .execute();
    return {
      value: { kind: "dropped" },
      affectedChannelIds: CHANNELS,
      interruptedChannelIds,
    };
  };

/** What a channel airs, soonest first. */
async function airs(db: Kysely<DatabaseSchema>, channelId: string) {
  return (await readScheduleEntries(db, channelId)).map(
    (entry) => entry.media_item_id,
  );
}

/** Which channels still wait to be rebuilt, and how. */
async function readWaiting(db: Kysely<DatabaseSchema>) {
  const rows = await db
    .selectFrom("channel_schedule_states")
    .select(["channel_id", "pending_rebuild"])
    .where("pending_rebuild", "is not", null)
    .orderBy("channel_id")
    .execute();
  return rows.map((row) => [row.channel_id, row.pending_rebuild]);
}

/** Makes every rebuild of a channel fail until the trigger is dropped. */
const failRebuildsOf = (db: Kysely<DatabaseSchema>, channelId: string) =>
  sql`create trigger fail_rebuild before delete on schedule_entries
    when old.channel_id = ${sql.lit(channelId)}
    begin select raise(abort, 'injected failure'); end`.execute(db);

describe("an input change to many channels", () => {
  it("rebuilds each in a transaction of its own, and all before it answers", async () => {
    const { db, service, transactions, log } = await setup();
    const revisions = () =>
      db
        .selectFrom("channel_schedule_states")
        .select(["schedule_revision", "programming_revision"])
        .execute();
    const before = await revisions();

    await service.applyInputChange(
      log,
      "membership_changed",
      dropSecondEpisode(),
    );

    expect(transactions.count).toBe(CHANNELS.length);
    for (const id of CHANNELS) {
      expect((await airs(db, id)).slice(0, 4)).toEqual([
        "item-001",
        "item-003",
        "item-001",
        "item-003",
      ]);
    }
    await expect(readWaiting(db)).resolves.toEqual([]);
    await expect(revisions()).resolves.toEqual(
      before.map((row) => ({
        schedule_revision: row.schedule_revision + 1,
        programming_revision: row.programming_revision + 1,
      })),
    );
  });

  it("lets a waiting read in after each transaction", async () => {
    const { db, service, transactions, log } = await setup();
    const seen: number[] = [];
    let isDone = false;
    const reads = (async () => {
      while (!isDone) {
        await db.selectFrom("channels").select("id").execute();
        seen.push(transactions.count);
        await yieldToEventLoop();
      }
    })();

    await service.applyInputChange(
      log,
      "membership_changed",
      dropSecondEpisode(),
    );
    isDone = true;
    await reads;

    expect(new Set(seen)).toEqual(new Set([0, 1, 2, 3]));
  });

  it("interrupts the channels it names first, and only those", async () => {
    const { db, service, log } = await setup();

    await service.applyInputChange(
      log,
      "media_removed",
      dropSecondEpisode(["second", "third"]),
    );

    const starts = async (id: string) =>
      (await readScheduleEntries(db, id))[0]?.starts_at;
    await expect(starts(FIRST)).resolves.toBe(T0);
    await expect(starts("second")).resolves.toBe(T0 + 10 * MINUTE);
    await expect(starts("third")).resolves.toBe(T0 + 10 * MINUTE);
    await expect(readWaiting(db)).resolves.toEqual([]);
  });

  it("logs a rebuild that fails, goes on with the rest, and tries again at the next extension", async () => {
    const { db, service, log } = await setup();
    await failRebuildsOf(db, "second");
    const old = await airs(db, "second");
    log.lines.length = 0;

    await service.applyInputChange(
      log,
      "membership_changed",
      dropSecondEpisode(),
    );

    expect(log.lines.filter(({ level }) => level === "warn")).toMatchObject([
      { fields: { channelId: "second", reason: "membership_changed" } },
    ]);
    await expect(readWaiting(db)).resolves.toEqual([["second", "regenerate"]]);
    await expect(airs(db, "second")).resolves.toEqual(old);
    expect(await airs(db, "third")).not.toContain("item-002");

    await sql`drop trigger fail_rebuild`.execute(db);
    await service.ensureCoverage("second", log);

    expect(await airs(db, "second")).not.toContain("item-002");
    await expect(readWaiting(db)).resolves.toEqual([]);
  });

  it.each([
    ["regenerate", [], T0],
    ["interrupt", CHANNELS, T0 + 12 * MINUTE],
  ])(
    "is finished by a restart after a stop in between, to %s",
    async (kind, interrupted, startsAt) => {
      const { dataDirectory, db, clock, service, log } = await setup();
      await failRebuildsOf(db, "third");
      await service.applyInputChange(
        log,
        "media_removed",
        dropSecondEpisode(interrupted),
      );
      await expect(readWaiting(db)).resolves.toEqual([["third", kind]]);
      await sql`drop trigger fail_rebuild`.execute(db);

      const { db: reopened } = await openTestDatabase(dataDirectory);
      clock.set(T0 + 12 * MINUTE);
      await new ScheduleService(reopened, { now: clock.now }).ensureAllEnabled(
        log,
      );

      const entries = await readScheduleEntries(reopened, "third");
      expect(entries[0]?.starts_at).toBe(startsAt);
      expect(entries.map((entry) => entry.media_item_id)).not.toContain(
        "item-002",
      );
      await expect(readWaiting(reopened)).resolves.toEqual([]);
    },
  );

  it("answers once every channel is on its new schedule, before the rest of its hours", async () => {
    const { db, service, transactions, log } = await setup(20);
    const readCoverage = async () =>
      (
        await db
          .selectFrom("channel_schedule_states")
          .select("last_generated_through")
          .execute()
      ).map((row) => row.last_generated_through);

    await service.applyInputChange(
      log,
      "membership_changed",
      dropSecondEpisode(),
    );

    expect(transactions.count).toBe(CHANNELS.length);
    await expect(readWaiting(db)).resolves.toEqual([]);
    for (const id of CHANNELS) {
      expect(await airs(db, id)).not.toContain("item-002");
    }

    // Nobody asks for more, and it is generated all the same.
    await vi.waitFor(async () => {
      for (const through of await readCoverage()) {
        expect(through).toBeGreaterThanOrEqual(
          T0 + 10 * MINUTE + SCHEDULE_HORIZON_MS,
        );
      }
    });
  });

  it("finishes the channel under way at a shutdown, and starts no other", async () => {
    const { db, service, transactions, log } = await setup(20);
    await service.applyInputChange(
      log,
      "membership_changed",
      dropSecondEpisode(),
    );

    await service.shutdown();

    const { count } = transactions;
    const covered = await db
      .selectFrom("channel_schedule_states")
      .select("channel_id")
      .where(
        "last_generated_through",
        ">=",
        T0 + 10 * MINUTE + SCHEDULE_HORIZON_MS,
      )
      .execute();
    expect(covered.length).toBeLessThanOrEqual(1);
    await service.coverageCompleted();
    expect(transactions.count).toBe(count);
  });

  it.each(["a restart", "the next extension"])(
    "never interrupts a later program than the one the owner chose, after %s",
    async (cause) => {
      const { dataDirectory, db, clock, service, log } = await setup();
      await failRebuildsOf(db, "third");
      await service.applyInputChange(
        log,
        "media_removed",
        dropSecondEpisode(CHANNELS),
      );
      await sql`drop trigger fail_rebuild`.execute(db);
      const [, next] = await readScheduleEntries(db, "third");
      // Into the program after the one on the air at the change.
      clock.set(T0 + 30 * MINUTE);

      if (cause === "a restart") {
        const reopened = await openTestDatabase(dataDirectory);
        await new ScheduleService(reopened.db, {
          now: clock.now,
        }).ensureAllEnabled(log);
      } else {
        await service.ensureCoverage("third", log);
      }

      const [, airing, ...later] = await readScheduleEntries(db, "third");
      expect(airing).toEqual(next);
      expect(later[0]?.starts_at).toBe(next.ends_at);
      expect(later.map((entry) => entry.media_item_id)).not.toContain(
        "item-002",
      );
      await expect(readWaiting(db)).resolves.toEqual([]);
    },
  );
});
