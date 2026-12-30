import { SCHEDULE_HORIZON_MS } from "@krazitv/krazi-brain";
import { DEFAULT_BROADCAST_PROFILE } from "@krazitv/signal";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BroadcastProfileRepository } from "../broadcast-profiles/broadcast-profile-repository.js";
import { PREPARE_LEAD_MS } from "../channels/runtime/prepare-lead.js";
import { RECOVERY_TIMEOUT_MS } from "../channels/runtime/recovery-timeout.js";
import { SqliteTransitionCoordinator } from "../channels/runtime/sqlite-transition-coordinator.js";
import { EXTENSION_DELAY_MS } from "../schedules/extension/coverage-extender.js";
import { SCHEDULE_REQUEST_LIMIT_MS } from "../schedules/schedule-coverage.js";
import { ScheduleService } from "../schedules/schedule-service.js";
import { savedProfileFixture } from "../testing/broadcast-profile-fixtures.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import { manualClock } from "../testing/manual-clock.js";
import { ManualTimers } from "../testing/manual-timers.js";
import { openRacingSchedule } from "../testing/racing-schedule.js";
import { sequentialIds } from "../testing/record-sources.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  readOnlyScheduleState,
  readScheduleEntries,
  seedScheduleScenario,
  type ScheduleScenarioOptions,
} from "../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../testing/test-environment.js";
import { unwrittenCoverage } from "../testing/unwritten-coverage.js";
import type { PlayoutTimeline } from "./contracts.js";
import { PlayoutService } from "./playout-service.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const T0 = FIXTURE_TIME;
// Eight minutes into the second episode of a schedule anchored at T0.
const MID_SECOND = T0 + 30 * MINUTE;
const EPISODES = [22, 23, 24].map((minutes) => ({
  durationMs: minutes * MINUTE,
}));

// Three chronological episodes on a manual clock, with the service under test
// sharing the schedule service's clock and extending when the test fires a timer.
async function setup(scenario: Partial<ScheduleScenarioOptions> = {}) {
  const { db } = await openTestDatabase();
  const { channelId } = await seedScheduleScenario(db, {
    items: EPISODES,
    source: "chronological",
    ...scenario,
  });
  const clock = manualClock(T0);
  const schedules = new ScheduleService(db, {
    now: clock.now,
    createId: sequentialIds("entry"),
  });
  const timers = new ManualTimers();
  const playout = new PlayoutService(db, schedules, { timers });
  const log = recordingLog();
  return { db, channelId, clock, timers, schedules, playout, log };
}

describe("PlayoutService.getCurrent", () => {
  it("ensures coverage for a channel short of its horizon, then answers from the new schedule", async () => {
    const { db, channelId, playout, log } = await setup();

    const state = await playout.getCurrent(channelId, MID_SECOND, log);

    const { schedule_revision } = await readOnlyScheduleState(db);
    expect(state).toMatchObject({
      kind: "current",
      channelId,
      scheduleRevision: schedule_revision,
      evaluatedAt: MID_SECOND,
      currentItem: {
        scheduleEntryId: "entry-002",
        startsAt: T0 + 22 * MINUTE,
        offsetMs: 8 * MINUTE,
      },
      nextItem: { scheduleEntryId: "entry-003", startsAt: T0 + 45 * MINUTE },
    });
  });

  it("evaluates at the clock's time when no instant is given", async () => {
    const { channelId, clock, playout, log } = await setup();
    await playout.getCurrent(channelId, undefined, log);
    clock.set(MID_SECOND);

    const state = await playout.getCurrent(channelId, undefined, log);

    expect(state).toMatchObject({
      evaluatedAt: MID_SECOND,
      currentItem: { scheduleEntryId: "entry-002", offsetMs: 8 * MINUTE },
    });
  });

  it("answers a covered channel without ensuring coverage again", async () => {
    const { channelId, clock, schedules, playout, log } = await setup();
    const first = await playout.getCurrent(channelId, MID_SECOND, log);
    const ensureCoverage = vi.spyOn(schedules, "ensureCoverage");
    clock.advance(MINUTE);

    const second = await playout.getCurrent(channelId, MID_SECOND, log);

    expect(ensureCoverage).not.toHaveBeenCalled();
    expect(second).toEqual(first);
  });

  it("reports unavailable when coverage is still short after its one retry", async () => {
    const { db, channelId, clock } = await setup();
    const coverage = unwrittenCoverage(clock.now);
    const playout = new PlayoutService(db, coverage);

    await expect(
      playout.getCurrent(channelId, MID_SECOND, recordingLog()),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(coverage.calls).toBe(1);
  });

  it("retries against the first snapshot's target even when the clock moves during the write", async () => {
    const { db, channelId, clock, schedules } = await setup();
    // The clock passes an hour while coverage is written, so a recomputed
    // horizon would reach past what the write produced.
    const playout = new PlayoutService(db, {
      ensureCoverage: async (...args) => {
        const result = await schedules.ensureCoverage(...args);
        clock.advance(HOUR);
        return result;
      },
      isUnfinished: (id) => schedules.isUnfinished(id),
      now: clock.now,
    });

    await expect(
      playout.getCurrent(channelId, MID_SECOND, recordingLog()),
    ).resolves.toMatchObject({ kind: "current" });
  });

  it("reports a schedule gap at revision 0 for an unschedulable channel with no entries", async () => {
    const { channelId, playout, log } = await setup({ source: null });

    await expect(
      playout.getCurrent(channelId, MID_SECOND, log),
    ).resolves.toEqual({
      kind: "no_current",
      channelId,
      scheduleRevision: 0,
      evaluatedAt: MID_SECOND,
      currentItem: null,
      nextItem: null,
      reason: "schedule_gap",
    });
  });

  it("still serves the airing entry once the channel becomes unschedulable", async () => {
    const { db, channelId, clock, playout, log } = await setup();
    await playout.getCurrent(channelId, T0, log);
    await db.deleteFrom("programming_blocks").execute();
    // A minute later the horizon is short again, and ensuring it now fails.
    clock.set(T0 + MINUTE);

    const state = await playout.getCurrent(channelId, undefined, log);

    expect(state).toMatchObject({
      kind: "current",
      currentItem: { scheduleEntryId: "entry-001", offsetMs: MINUTE },
    });
  });

  it("reports unavailable media without touching the schedule", async () => {
    const { db, channelId, playout, log } = await setup();
    await playout.getCurrent(channelId, T0, log);
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "item-002")
      .execute();
    const before = await readScheduleEntries(db, channelId);

    const state = await playout.getCurrent(channelId, MID_SECOND, log);

    expect(state).toMatchObject({
      kind: "no_current",
      reason: "media_unavailable",
      scheduleEntryId: "entry-002",
    });
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual(before);
  });

  it("reports a disabled channel without generating", async () => {
    const { db, channelId, playout, log } = await setup({ enabled: false });

    await expect(
      playout.getCurrent(channelId, MID_SECOND, log),
    ).resolves.toEqual({ kind: "disabled" });
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
  });

  it("reports an unknown channel", async () => {
    const { playout, log } = await setup();

    await expect(
      playout.getCurrent("channel-missing", MID_SECOND, log),
    ).resolves.toEqual({ kind: "not_found" });
  });

  it("rejects an instant past the request limit without generating", async () => {
    const { db, channelId, playout, log } = await setup();

    await expect(
      playout.getCurrent(channelId, T0 + SCHEDULE_REQUEST_LIMIT_MS + 1, log),
    ).resolves.toEqual({
      kind: "through_out_of_range",
      latestThrough: T0 + SCHEDULE_REQUEST_LIMIT_MS,
    });
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
  });

  it("ensures coverage through a future instant beyond the horizon", async () => {
    const { channelId, playout, log } = await setup();
    const later = T0 + SCHEDULE_HORIZON_MS + 2 * HOUR;

    const state = await playout.getCurrent(channelId, later, log);

    expect(state).toMatchObject({ kind: "current", evaluatedAt: later });
  });
});

describe("PlayoutService.getCurrentBroadcast", () => {
  it("answers the channel state with the profile of the same snapshot", async () => {
    const { writer, other, channelId } = await openRacingSchedule();
    const profiles = new BroadcastProfileRepository(writer);
    // Saves on another connection once the read's snapshot is fixed.
    let saves = 0;
    const playout = new PlayoutService(
      other,
      unwrittenCoverage(() => T0),
      {
        afterRevisionRead: async () => {
          saves += 1;
          if (saves === 1) await profiles.save(channelId, savedProfileFixture);
        },
      },
    );
    const log = recordingLog();

    const during = await playout.getCurrentBroadcast(channelId, T0, log);
    const after = await playout.getCurrentBroadcast(channelId, T0, log);

    const state = await playout.getCurrent(channelId, T0, log);
    expect(state).toMatchObject({ kind: "current" });
    expect(during).toEqual({
      kind: "broadcast",
      state,
      broadcastProfile: DEFAULT_BROADCAST_PROFILE,
    });
    expect(after).toEqual({
      kind: "broadcast",
      state,
      broadcastProfile: savedProfileFixture,
    });
  });
});

describe("PlayoutService.getFollowing", () => {
  it("selects the contiguous items after a cursor entry", async () => {
    const { channelId, playout, log } = await setup();
    await playout.getCurrent(channelId, T0, log);

    const following = await playout.getFollowing(
      channelId,
      { kind: "program", scheduleEntryId: "entry-001", position: 0 },
      2,
      log,
    );

    expect(following).toMatchObject({
      status: "selected",
      items: [
        { scheduleEntryId: "entry-002", startsAt: T0 + 22 * MINUTE },
        { scheduleEntryId: "entry-003", startsAt: T0 + 45 * MINUTE },
      ],
    });
  });

  it("reports a cursor entry that no longer exists as stale", async () => {
    const { channelId, playout, log } = await setup();

    await expect(
      playout.getFollowing(
        channelId,
        { kind: "program", scheduleEntryId: "entry-gone", position: 0 },
        2,
        log,
      ),
    ).resolves.toMatchObject({ status: "stale_entry", items: [] });
  });

  it("ensures coverage before selecting", async () => {
    const { db, channelId, playout, log } = await setup();

    const following = await playout.getFollowing(
      channelId,
      { kind: "program", scheduleEntryId: "entry-001", position: 0 },
      1,
      log,
    );

    const { schedule_revision } = await readOnlyScheduleState(db);
    expect(following).toMatchObject({
      status: "selected",
      scheduleRevision: schedule_revision,
      items: [{ scheduleEntryId: "entry-002" }],
    });
  });

  it.each([0, -1, 1.5])(
    "rejects a count of %s before ensuring coverage",
    async (count) => {
      const { db, channelId, playout, log } = await setup();

      await expect(
        playout.getFollowing(
          channelId,
          { kind: "program", scheduleEntryId: "entry-001", position: 0 },
          count,
          log,
        ),
      ).rejects.toThrow("following count must be a positive integer");
      await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
    },
  );

  it("reports a disabled channel", async () => {
    const { channelId, playout, log } = await setup({ enabled: false });

    await expect(
      playout.getFollowing(
        channelId,
        { kind: "program", scheduleEntryId: "entry-001", position: 0 },
        1,
        log,
      ),
    ).resolves.toEqual({ kind: "disabled" });
  });
});

describe("PlayoutService lookups of a channel short of its horizon", () => {
  // The cursor of the episode airing from T0, whose next starts at 22 minutes.
  const FIRST = {
    kind: "program",
    scheduleEntryId: "entry-001",
    position: 0,
  } as const;

  // A channel covered for a horizon from T0 and read five minutes later, so every
  // lookup finds the horizon short. `lookups` names each kind of lookup.
  async function setupShort() {
    const context = await setup();
    const { channelId, clock, schedules, playout, log } = context;
    await schedules.ensureCoverage(channelId, log);
    clock.advance(5 * MINUTE);
    const lookups = {
      current: () => playout.getCurrent(channelId, undefined, log),
      broadcast: () => playout.getCurrentBroadcast(channelId, clock.now(), log),
      following: () => playout.getFollowing(channelId, FIRST, 1, log),
    };
    return { ...context, lookups };
  }

  it.each(["current", "broadcast", "following"] as const)(
    "answers the %s lookup from what is stored, then extends the channel once",
    async (kind) => {
      const { db, channelId, clock, timers, schedules, lookups } =
        await setupShort();
      const ensureCoverage = vi.spyOn(schedules, "ensureCoverage");
      const before = await readScheduleEntries(db, channelId);

      const answer = await lookups[kind]();
      await lookups[kind]();

      expect(ensureCoverage).not.toHaveBeenCalled();
      expect(timers.delays).toEqual([EXTENSION_DELAY_MS]);
      clock.advance(EXTENSION_DELAY_MS);
      timers.fire(EXTENSION_DELAY_MS);
      await vi.waitFor(async () => {
        const state = await readOnlyScheduleState(db);
        expect(state.schedule_revision).toBe(2);
        expect(state.last_generated_through).toBeGreaterThanOrEqual(
          clock.now() + SCHEDULE_HORIZON_MS,
        );
      });
      expect(ensureCoverage).toHaveBeenCalledTimes(1);
      const after = await readScheduleEntries(db, channelId);
      expect(after.slice(0, before.length)).toEqual(before);
      clock.advance(-EXTENSION_DELAY_MS);
      // The extension changed nothing the lookup answered but the revision.
      expect(withoutRevisions(await lookups[kind]())).toEqual(
        withoutRevisions(answer),
      );
    },
  );

  it("extends first when the item after the airing one is not stored", async () => {
    const { db, channelId, clock, playout, log, timers } = await setupShort();
    const entries = await readScheduleEntries(db, channelId);
    const last = entries.at(-1)!;
    clock.set(last.starts_at + MINUTE);

    const state = await playout.getCurrent(channelId, undefined, log);

    expect(state).toMatchObject({
      kind: "current",
      scheduleRevision: 2,
      currentItem: { scheduleEntryId: last.id },
      nextItem: { startsAt: last.ends_at },
    });
    expect(timers.delays).toEqual([]);
  });

  it("extends first when the entry that may end the following item is not stored", async () => {
    const { db, channelId, clock, playout, log } = await setupShort();
    const entries = await readScheduleEntries(db, channelId);
    const [cursor, last] = entries.slice(-2);
    clock.set(cursor.ends_at - MINUTE);

    const following = await playout.getFollowing(
      channelId,
      { kind: "program", scheduleEntryId: cursor.id, position: 0 },
      1,
      log,
    );

    expect(following).toMatchObject({
      status: "selected",
      scheduleRevision: 2,
      items: [{ scheduleEntryId: last.id }],
    });
  });

  it("commits a transition prepared from stored entries at the last moment its worker may", async () => {
    const { db, channelId, clock, timers, playout, lookups, log } =
      await setupShort();
    // A tune whose extension would be due between the lookup and the commit.
    const boundary = T0 + 22 * MINUTE;
    clock.set(boundary - 8_000);
    await lookups.broadcast();
    clock.set(boundary - PREPARE_LEAD_MS);
    const following = await playout.getFollowing(channelId, FIRST, 1, log);
    const next = "items" in following ? following.items[0] : undefined;

    clock.set(boundary - 8_000 + EXTENSION_DELAY_MS);
    timers.fire(EXTENSION_DELAY_MS);
    // The timer only looks again; the lookup put the extension off.
    await vi.waitFor(() => expect(timers.delays).toEqual([5_000]));
    clock.set(boundary + RECOVERY_TIMEOUT_MS - 1);
    const commit = vi.fn();
    const outcome = await new SqliteTransitionCoordinator(db, clock.now, {
      writeAuthorityWaitMs: 1_000,
    }).commitPreparedTransition(
      {
        channelId,
        cursor: { kind: "program", scheduleEntryId: "entry-002" },
        scheduleRevision: next!.scheduleRevision,
      },
      commit,
    );

    expect(outcome).toBe("committed");
    expect(commit).toHaveBeenCalledTimes(1);
    clock.advance(1);
    timers.fire(5_000);
    await vi.waitFor(async () =>
      expect((await readOnlyScheduleState(db)).schedule_revision).toBe(2),
    );
  });

  it("extends first once a worker's lookups have put the extension off for a minute", async () => {
    const { db, clock, lookups } = await setupShort();
    await lookups.following();
    clock.advance(10_000);
    await expect(lookups.following()).resolves.toMatchObject({
      scheduleRevision: 1,
    });

    clock.advance(50_000);

    await expect(lookups.following()).resolves.toMatchObject({
      scheduleRevision: 2,
    });
    expect((await readOnlyScheduleState(db)).schedule_revision).toBe(2);
  });

  it("finishes a schedule first when only its first chunk is written", async () => {
    const { db, channelId, clock, log } = await setup();
    const schedules = new ScheduleService(db, {
      now: clock.now,
      entriesPerTransaction: 40,
      createId: sequentialIds("entry"),
    });
    const playout = new PlayoutService(db, schedules);
    let following: ReturnType<PlayoutService["getFollowing"]> | undefined;

    // The lookup starts once the first chunk stands, before the others follow.
    await schedules.applyInputChange(
      log,
      "assignment_changed",
      async () => ({ value: undefined, affectedChannelIds: [channelId] }),
      () => void (following = playout.getFollowing(channelId, FIRST, 1, log)),
    );

    // Nothing was written after it, so the revision it selected at stands.
    const { schedule_revision } = await readOnlyScheduleState(db);
    expect(schedule_revision).toBeGreaterThan(1);
    await expect(following).resolves.toMatchObject({
      status: "selected",
      scheduleRevision: schedule_revision,
    });
  });

  it("still answers after shutdown, without extending any more", async () => {
    const { timers, schedules, playout, lookups } = await setupShort();
    await lookups.current();
    const ensureCoverage = vi.spyOn(schedules, "ensureCoverage");

    await playout.shutdown();

    await expect(lookups.current()).resolves.toMatchObject({ kind: "current" });
    expect(timers.delays).toEqual([]);
    expect(ensureCoverage).not.toHaveBeenCalled();
  });
});

/** Drops the revision, which alone an extension may change in an answer. */
function withoutRevisions(answer: unknown): unknown {
  return JSON.parse(
    JSON.stringify(answer, (key, value: unknown) =>
      key === "scheduleRevision" ? undefined : value,
    ),
  );
}

describe("PlayoutService.getTimeline", () => {
  it("ensures coverage, then returns the playable items overlapping the window in order", async () => {
    const { db, channelId, playout, log } = await setup();

    const timeline = await playout.getTimeline(
      channelId,
      T0 + 10 * MINUTE,
      T0 + 50 * MINUTE,
      log,
    );

    const { schedule_revision } = await readOnlyScheduleState(db);
    expect(timeline).toMatchObject({
      kind: "timeline",
      channelId,
      scheduleRevision: schedule_revision,
      items: [
        { scheduleEntryId: "entry-001", startsAt: T0 },
        { scheduleEntryId: "entry-002", startsAt: T0 + 22 * MINUTE },
        { scheduleEntryId: "entry-003", startsAt: T0 + 45 * MINUTE },
      ],
    });
  });

  it("excludes an entry that only touches a window edge", async () => {
    const { channelId, playout, log } = await setup();

    const timeline = await playout.getTimeline(
      channelId,
      T0 + 22 * MINUTE,
      T0 + 45 * MINUTE,
      log,
    );

    expect(timeline).toMatchObject({
      items: [{ scheduleEntryId: "entry-002" }],
    });
  });

  it("omits an entry whose media is not playable", async () => {
    const { db, channelId, playout, log } = await setup();
    await playout.getCurrent(channelId, T0, log);
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", "item-002")
      .execute();

    const timeline = await playout.getTimeline(
      channelId,
      T0,
      T0 + 69 * MINUTE,
      log,
    );

    expect(timeline).toMatchObject({
      items: [
        { scheduleEntryId: "entry-001" },
        { scheduleEntryId: "entry-003" },
      ],
    });
  });

  it("ensures coverage through a window end beyond the horizon", async () => {
    const { channelId, playout, log } = await setup();
    const start = T0 + SCHEDULE_HORIZON_MS + HOUR;

    const timeline = await playout.getTimeline(
      channelId,
      start,
      start + HOUR,
      log,
    );

    // Without coverage through the end, the window would have no items at all.
    expect(timeline).toMatchObject({ kind: "timeline" });
    expect(
      (timeline as PlayoutTimeline).items.at(-1)?.endsAt,
    ).toBeGreaterThanOrEqual(start + HOUR);
  });

  it("rejects a window end past the request limit without generating", async () => {
    const { db, channelId, playout, log } = await setup();
    const end = T0 + SCHEDULE_REQUEST_LIMIT_MS + 1;

    await expect(
      playout.getTimeline(channelId, end - HOUR, end, log),
    ).resolves.toEqual({
      kind: "through_out_of_range",
      latestThrough: T0 + SCHEDULE_REQUEST_LIMIT_MS,
    });
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
  });

  it("returns no items at revision 0 for an unschedulable channel with no entries", async () => {
    const { channelId, playout, log } = await setup({ source: null });

    await expect(
      playout.getTimeline(channelId, T0, T0 + HOUR, log),
    ).resolves.toEqual({
      kind: "timeline",
      channelId,
      scheduleRevision: 0,
      items: [],
    });
  });

  it("reports unavailable when coverage is still short after its one retry", async () => {
    const { db, channelId, clock } = await setup();
    const coverage = unwrittenCoverage(clock.now);
    const playout = new PlayoutService(db, coverage);

    await expect(
      playout.getTimeline(channelId, T0, T0 + HOUR, recordingLog()),
    ).resolves.toEqual({ kind: "unavailable" });
    expect(coverage.calls).toBe(1);
  });

  it("reports a disabled channel without generating", async () => {
    const { db, channelId, playout, log } = await setup({ enabled: false });

    await expect(
      playout.getTimeline(channelId, T0, T0 + HOUR, log),
    ).resolves.toEqual({ kind: "disabled" });
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
  });

  it("reports an unknown channel", async () => {
    const { playout, log } = await setup();

    await expect(
      playout.getTimeline("channel-missing", T0, T0 + HOUR, log),
    ).resolves.toEqual({ kind: "not_found" });
  });
});
