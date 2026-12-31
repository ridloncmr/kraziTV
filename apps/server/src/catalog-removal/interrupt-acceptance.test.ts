// Spec 0010 acceptance: removing media with airing "interrupt" replaces what
// a channel is airing and stops its stream worker after the commit.
import { type Kysely, sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SignalPlayoutAdapter } from "../channels/runtime/signal-playout-adapter.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { PlayoutService } from "../playout/playout-service.js";
import { EXTENSION_DELAY_MS } from "../schedules/extension/coverage-extender.js";
import { ScheduleService } from "../schedules/schedule-service.js";
import { send, updateChannel } from "../testing/api-requests.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import { RecordingChannelRuntime } from "../testing/recording-channel-runtime.js";
import { manualClock } from "../testing/manual-clock.js";
import { ManualTimers } from "../testing/manual-timers.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  insertCollectionAssignment,
  readOnlyScheduleState,
  readScheduleEntries,
  seedScheduleScenario,
} from "../testing/schedule-fixtures.js";
import { startScheduleScenarioServer } from "../testing/schedule-server.js";
import { createBarrier } from "../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  startTestServer,
} from "../testing/test-environment.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const T0 = FIXTURE_TIME;
// The IDs seedScheduleScenario writes; item-001 airs first, from T0 for 22 minutes.
const CHANNEL_ID = channelFixture.id;
const [A, B] = ["item-001", "item-002"];
const NOW = T0 + 5 * MINUTE;

// Boots the episode scenario five minutes into item-001 and returns the
// recording runtime the default composition stops channels through.
async function startInterruptServer(channelStopTimeoutMs?: number) {
  const started = await startScheduleScenarioServer(
    {},
    { channelStopTimeoutMs },
  );
  started.clock.set(NOW);
  const runtime = started.dependencies
    .channelRuntime as RecordingChannelRuntime;
  return { ...started, runtime };
}

// Removes item-001 with the given airing choice.
function removeAiring(
  server: Parameters<typeof send>[0],
  airing: "finish" | "interrupt",
) {
  return send(server, "POST", "/catalog-removals", {
    target: { mediaItemIds: [A] },
    airing,
  });
}

describe("catalog removal with airing interrupt", () => {
  it("replaces the airing entry from now, stops the worker after the commit, and leaves the removed item to the next purge", async () => {
    const { server, db, clock, runtime, dependencies } =
      await startInterruptServer();
    const revision = (await readOnlyScheduleState(db)).schedule_revision;
    const [airing] = await readScheduleEntries(db, CHANNEL_ID);
    let entriesAtStop: string[] = [];
    runtime.onStop = async () => {
      entriesAtStop = (await readScheduleEntries(db, CHANNEL_ID)).map(
        (entry) => entry.id,
      );
    };

    const removal = await removeAiring(server, "interrupt");

    expect(removal).toEqual({
      status: 200,
      body: {
        removedItemCount: 1,
        finishing: [],
        interruptedChannelIds: [CHANNEL_ID],
        stopFailedChannelIds: [],
        affectedChannelIds: [CHANNEL_ID],
      },
    });
    const entries = await readScheduleEntries(db, CHANNEL_ID);
    // Progress restored from the deleted entries starts the shortened
    // collection over, at its new first member.
    expect(entries[0]).toMatchObject({ starts_at: NOW, media_item_id: B });
    expect(entries.map((entry) => entry.id)).not.toContain(airing?.id);
    expect(entries.some((entry) => entry.media_item_id === A)).toBe(false);
    await expect(readOnlyScheduleState(db)).resolves.toMatchObject({
      schedule_revision: revision + 1,
    });
    // Nothing holds the interrupted item any more.
    await dependencies.catalogRemovals.purge(recordingLog());
    await expect(
      db.selectFrom("media_items").select("id").where("id", "=", A).execute(),
    ).resolves.toEqual([]);
    // The stop ran after the commit: it already saw the new schedule.
    expect(runtime.stops).toEqual([
      { channelId: CHANNEL_ID, reason: "interrupted" },
    ]);
    expect(entriesAtStop).toEqual(entries.map((entry) => entry.id));

    clock.advance(MINUTE);
    await expect(
      send(server, "GET", `/channels/${CHANNEL_ID}/now`),
    ).resolves.toMatchObject({
      status: 200,
      body: { currentItem: { mediaItemId: B, offsetMs: MINUTE } },
    });
  });

  it("stops nothing when the airing program finishes", async () => {
    const { server, runtime } = await startInterruptServer();

    await expect(removeAiring(server, "finish")).resolves.toMatchObject({
      status: 200,
      body: { interruptedChannelIds: [], stopFailedChannelIds: [] },
    });
    expect(runtime.stops).toEqual([]);
  });

  it("reports a failed stop without rolling anything back", async () => {
    const { server, db, runtime } = await startInterruptServer();
    runtime.failure = new Error("worker would not stop");

    const removal = await removeAiring(server, "interrupt");

    expect(removal).toMatchObject({
      status: 200,
      body: {
        interruptedChannelIds: [CHANNEL_ID],
        stopFailedChannelIds: [CHANNEL_ID],
      },
    });
    const [first] = await readScheduleEntries(db, CHANNEL_ID);
    expect(first).toMatchObject({ starts_at: NOW, media_item_id: B });
  });

  it("reports a stop that misses its deadline; the worker it never reached recovers at the old entry's end", async () => {
    const { server, db, runtime, dependencies } =
      await startInterruptServer(20);
    const [airing] = await readScheduleEntries(db, CHANNEL_ID);
    const hung = createBarrier();
    runtime.onStop = () => hung.wait();

    try {
      await expect(removeAiring(server, "interrupt")).resolves.toMatchObject({
        status: 200,
        body: { stopFailedChannelIds: [CHANNEL_ID] },
      });
    } finally {
      hung.release();
    }

    // A worker still playing the deleted entry asks for what follows it at
    // the entry's end: its cursor is stale, and fresh selection finds the
    // rebuilt schedule. The existing recovery path, through the real adapter.
    const adapter = new SignalPlayoutAdapter(
      dependencies.playout,
      dependencies.channels,
      recordingLog(),
      "UTC",
    );
    await expect(
      adapter.getFollowing(
        CHANNEL_ID,
        { kind: "program", scheduleEntryId: airing.id, position: 0 },
        1,
      ),
    ).resolves.toMatchObject({ status: "stale_entry", items: [] });
    await expect(
      adapter.getCurrent(CHANNEL_ID, airing.ends_at),
    ).resolves.toMatchObject({ status: "current", item: { mediaItemId: B } });
  });

  it("makes a disable of the same channel wait for the interrupt's stop", async () => {
    const { server, runtime } = await startInterruptServer();
    const stopping = createBarrier();
    let released = false;
    let disableStoppedAfterRelease: boolean | undefined;
    runtime.onStop = async (stop) => {
      if (stop.reason === "interrupted") return stopping.wait();
      disableStoppedAfterRelease = released;
    };

    const removal = removeAiring(server, "interrupt");
    await stopping.reached;
    const disable = updateChannel(server, CHANNEL_ID, { enabled: false });
    // Event-loop turns, not a timer: enough for a disable that skipped the
    // lock to commit and reach its stop while the interrupt still holds.
    for (let turn = 0; turn < 20; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(runtime.stops).toHaveLength(1);
    released = true;
    stopping.release();

    await expect(removal).resolves.toMatchObject({ status: 200 });
    expect((await disable).statusCode).toBe(200);
    expect(runtime.stops).toEqual([
      { channelId: CHANNEL_ID, reason: "interrupted" },
      { channelId: CHANNEL_ID, reason: "disabled" },
    ]);
    expect(disableStoppedAfterRelease).toBe(true);
  });
});

describe("catalog removal with airing interrupt on several channels", () => {
  /**
   * Boots three channels five minutes into item-001, stored a few entries at a
   * time, with no time for a second channel in the removal's own transaction.
   * Counts the schedule service's transactions from there.
   */
  async function startThree() {
    const clock = manualClock(T0);
    const transactions = { count: 0 };
    const { server, db, dependencies } = await startTestServer({
      seed: async (db) => {
        await seedScheduleScenario(db, {
          items: [22, 23, 24].map((minutes) => ({
            durationMs: minutes * MINUTE,
          })),
          source: "chronological",
        });
        for (const [index, id] of ["second", "third"].entries()) {
          await db
            .insertInto("channels")
            .values({
              ...channelFixture,
              id,
              number: String(index + 2),
              name: id,
            })
            .execute();
          await insertCollectionAssignment(db, {
            id: `${id}-show`,
            channelId: id,
          });
        }
      },
      overrides: (db) => ({
        schedules: new ScheduleService(db, {
          now: clock.now,
          entriesPerTransaction: 20,
          inputChangeMs: 0,
          transactionHooks: {
            afterBegin: () => {
              transactions.count += 1;
            },
          },
        }),
      }),
    });
    await server.ready();
    clock.set(NOW);
    transactions.count = 0;
    const runtime = dependencies.channelRuntime as RecordingChannelRuntime;
    return { server, db, clock, dependencies, runtime, transactions };
  }

  /** Makes every rebuild of the third channel fail until the trigger is dropped. */
  const failRebuildOfThird = (db: Kysely<DatabaseSchema>) =>
    sql`create trigger fail_rebuild before delete on schedule_entries
      when old.channel_id = 'third'
      begin select raise(abort, 'injected failure'); end`.execute(db);

  it("stops each channel's viewers as soon as that channel is rebuilt", async () => {
    const { server, runtime, transactions } = await startThree();
    const stops: [string, number][] = [];
    runtime.onStop = ({ channelId }) => {
      stops.push([channelId, transactions.count]);
    };

    await expect(removeAiring(server, "interrupt")).resolves.toMatchObject({
      status: 200,
      body: { stopFailedChannelIds: [] },
    });

    // In the order of their rebuilding, none after another channel's.
    expect(stops.map(([, count]) => count)).toEqual([1, 2, 3]);
    expect(stops.map(([id]) => id).sort()).toEqual(
      [CHANNEL_ID, "second", "third"].sort(),
    );
  });

  it("leaves a channel whose rebuild failed on the air, and says it was not stopped", async () => {
    const { server, db, runtime } = await startThree();
    await failRebuildOfThird(db);

    const { status, body } = await removeAiring(server, "interrupt");

    expect(status).toBe(200);
    expect(body).toMatchObject({ stopFailedChannelIds: ["third"] });
    expect(runtime.stops.map(({ channelId }) => channelId)).not.toContain(
      "third",
    );
    expect(runtime.stops).toHaveLength(2);
  });

  it("never cuts a later program when a failed rebuild is made up for", async () => {
    const { server, db, clock, dependencies } = await startThree();
    await failRebuildOfThird(db);
    await removeAiring(server, "interrupt");
    await sql`drop trigger fail_rebuild`.execute(db);
    // Fifteen minutes into item-003, which nobody removed.
    clock.set(T0 + 60 * MINUTE);

    await dependencies.schedules.ensureCoverage("third", recordingLog());

    const entries = await readScheduleEntries(db, "third");
    expect(
      entries
        .slice(0, 4)
        .map((entry) => [
          entry.media_item_id,
          (entry.starts_at - T0) / MINUTE,
          (entry.ends_at - T0) / MINUTE,
        ]),
    ).toEqual([
      ["item-001", 0, 22],
      ["item-002", 22, 45],
      ["item-003", 45, 69],
      ["item-002", 69, 92],
    ]);
  });

  it("leads a viewer's lookup to a failed rebuild, however far the old schedule reaches", async () => {
    const { server, db, clock, dependencies } = await startThree();
    const { schedules } = dependencies;
    await schedules.ensureCoverage("third", recordingLog(), T0 + 6 * DAY);
    await failRebuildOfThird(db);
    await removeAiring(server, "finish");
    await sql`drop trigger fail_rebuild`.execute(db);
    const timers = new ManualTimers();
    const playout = new PlayoutService(db, schedules, { timers });
    clock.set(T0 + 30 * MINUTE);

    // Answered from what is stored, so the viewer waits for nothing.
    await expect(
      playout.getCurrentBroadcast("third", clock.now(), recordingLog()),
    ).resolves.toMatchObject({
      state: { currentItem: { mediaItemId: "item-002" } },
    });
    clock.set(clock.now() + EXTENSION_DELAY_MS);
    timers.fire(EXTENSION_DELAY_MS);

    await vi.waitFor(async () => {
      const future = (await readScheduleEntries(db, "third")).filter(
        (entry) => entry.starts_at > clock.now(),
      );
      expect(future.length).toBeGreaterThan(100);
      expect(future.map((entry) => entry.media_item_id)).not.toContain(A);
    });
    await playout.shutdown();
  });
});
