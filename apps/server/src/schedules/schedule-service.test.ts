import {
  deriveChannelSeed,
  deriveProgrammingSeed,
  SCHEDULE_HORIZON_MS,
} from "@krazitv/krazi-brain";
import { type Kysely, type Selectable, sql } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { ScheduleEntryTable } from "../database/schema/schedule-entry-table.js";
import { WriteAuthorityBusyError } from "../database/writes/immediate-transaction.js";
import { deletionChange } from "../media-collections/persistence/delete-collection.js";
import { membershipChange } from "../media-collections/persistence/replace-collection-members.js";
import type {
  AssignmentSettings,
  MemberSource,
} from "../programming-assignments/contracts.js";
import { AssignmentRepository } from "../programming-assignments/persistence/assignment-repository.js";
import { FIXTURE_TIME } from "../testing/catalog-fixtures.js";
import {
  assignmentFixture,
  assignmentMemberFixture,
  channelFixture,
} from "../testing/channel-fixtures.js";
import { episodeFacts, movieFacts } from "../testing/collection-fixtures.js";
import { manualClock } from "../testing/manual-clock.js";
import { correctionRow } from "../testing/metadata-match-fixtures.js";
import { EPISODE_REF } from "../testing/metadata-match-fixtures.js";
import { countQueries } from "../testing/query-counter.js";
import { sequentialIds } from "../testing/record-sources.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  insertCollectionAssignment,
  seedScheduleScenario,
  readScheduleEntries,
  type ScheduleScenarioOptions,
} from "../testing/schedule-fixtures.js";
import { createBarrier } from "../testing/test-barrier.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  openTestDatabase,
} from "../testing/test-environment.js";
import { channelInputChange } from "./channel-input-change.js";
import { SCHEDULE_REQUEST_LIMIT_MS } from "./schedule-coverage.js";
import { loadCollectionMembers } from "./persistence/assignment-sources.js";
import { ScheduleService } from "./schedule-service.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const EPISODES = [22, 23, 24].map((minutes) => ({
  durationMs: minutes * MINUTE,
}));
const T0 = FIXTURE_TIME;

// Seeds a scenario, defaulting to three chronological episodes, and builds a service on a manual clock.
async function setup(
  scenario: Partial<ScheduleScenarioOptions> = {},
  entriesPerTransaction?: number,
) {
  const { db } = await openTestDatabase();
  const { channelId, collectionId } = await seedScheduleScenario(db, {
    items: EPISODES,
    source: "chronological",
    ...scenario,
  });
  const clock = manualClock(T0);
  const service = new ScheduleService(db, {
    now: clock.now,
    createId: sequentialIds("entry"),
    entriesPerTransaction,
  });
  return { db, channelId, collectionId, clock, service, log: recordingLog() };
}

// Reads a channel's schedule state row, or undefined before the first generation.
function readState(db: Kysely<DatabaseSchema>, channelId: string) {
  return db
    .selectFrom("channel_schedule_states")
    .selectAll()
    .where("channel_id", "=", channelId)
    .executeTakeFirst();
}

// Reads every progress row in mode order, so tests also see rows that should not exist.
function readProgress(db: Kysely<DatabaseSchema>) {
  return db
    .selectFrom("channel_collection_progress")
    .selectAll()
    .orderBy("channel_id")
    .orderBy("media_collection_id")
    .orderBy("playback_mode")
    .execute();
}

// A covered result at a revision; tests that care about the exact end read the state row.
function covered(scheduleRevision: number) {
  return {
    kind: "covered",
    scheduleRevision,
    generatedThrough: expect.any(Number) as number,
  };
}

/** Asserts the transactional invariants: unique, increasing sequence numbers and contiguous, non-overlapping times. */
function expectContiguous(entries: Selectable<ScheduleEntryTable>[]): void {
  entries.forEach((entry, index) => {
    const previous = entries[index - 1];
    if (previous === undefined) return;
    expect(entry.sequence_number).toBeGreaterThan(previous.sequence_number);
    expect(entry.starts_at).toBe(previous.ends_at);
  });
}

describe("ScheduleService.ensureCoverage", () => {
  it("creates state at revision 1 and covers the horizon from the anchor", async () => {
    const { db, channelId, collectionId, service, log } = await setup();

    const result = await service.ensureCoverage(channelId, log);

    expect(result).toEqual(covered(1));
    const entries = await readScheduleEntries(db, channelId);
    const last = entries.at(-1)!;
    expect(entries[0]).toMatchObject({
      starts_at: T0,
      sequence_number: 0,
      title: "Item 1",
      playback_mode: "chronological",
      playback_index: 0,
    });
    expect(last.ends_at).toBeGreaterThanOrEqual(T0 + SCHEDULE_HORIZON_MS);
    expect(last.starts_at).toBeLessThan(T0 + SCHEDULE_HORIZON_MS);
    expectContiguous(entries);
    await expect(readState(db, channelId)).resolves.toEqual({
      channel_id: channelId,
      seed: deriveChannelSeed(channelId, T0),
      anchor_time: T0,
      last_generated_through: last.ends_at,
      next_sequence_number: entries.length,
      schedule_revision: 1,
      programming_revision: 1,
      programming_seed: deriveProgrammingSeed(channelId, T0),
      rebuild_count: 0,
      last_rebuild_key: null,
      pending_rebuild: null,
      pending_interrupt_entry_id: null,
      created_at: T0,
      updated_at: T0,
    });
    await expect(readProgress(db)).resolves.toEqual([
      {
        channel_id: channelId,
        media_collection_id: collectionId,
        playback_mode: "chronological",
        last_media_item_id: last.media_item_id,
        last_position: last.playback_index,
        next_selection_index: 0,
        reset_sequence_number: null,
        reset_count: 0,
        order_fingerprint: null,
        updated_at: T0,
      },
    ]);
    expect(log.lines).toEqual([]);
  });

  it("plays episode order from effective facts: corrections win and extras sort last", async () => {
    const { db, channelId, service, log } = await setup({
      items: [...EPISODES, { durationMs: 25 * MINUTE }],
      source: "episode",
    });
    await db
      .insertInto("content_facts")
      .values([
        episodeFacts("item-001", 2316, 1, 1),
        episodeFacts("item-002", 2316, 1, 2),
        episodeFacts("item-003", 2316, 1, 3),
        // An extra's stray facts would put it first if they were read.
        episodeFacts("item-004", 2316, 0, 1),
      ])
      .execute();
    await db
      .insertInto("metadata_matches")
      .values({
        media_item_id: "item-004",
        state: "unmatched",
        extra: 1,
        lookup_error: null,
        looked_up_at: null,
        evidence: "{}",
        matched_duration_ms: null,
      })
      .execute();
    await db
      .insertInto("metadata_corrections")
      .values(correctionRow("item-003", { season_number: 0 }))
      .execute();

    await service.ensureCoverage(channelId, log);

    const entries = await readScheduleEntries(db, channelId);
    expect(entries.slice(0, 4).map((entry) => entry.media_item_id)).toEqual([
      "item-003",
      "item-001",
      "item-002",
      "item-004",
    ]);
  });

  it("records the episode order a schedule starts from, never the order a later extension sees", async () => {
    const { db, channelId, clock, service, log } = await setup({
      source: "episode",
    });
    await db
      .insertInto("content_facts")
      .values([
        episodeFacts("item-001", 2316, 1, 1),
        episodeFacts("item-002", 2316, 1, 2),
        episodeFacts("item-003", 2316, 1, 3),
      ])
      .execute();
    const recorded = async () =>
      (await readProgress(db)).map((row) => row.order_fingerprint);
    await service.ensureCoverage(channelId, log);
    const first = await recorded();
    expect(first).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/)]);
    await db
      .insertInto("metadata_corrections")
      .values(correctionRow("item-002", { season_number: 2 }))
      .execute();

    // Extending appends to entries the old order produced, so the old
    // order stays recorded and a maintenance pass still sees the change.
    clock.advance(HOUR);
    await service.ensureCoverage(channelId, log);
    await expect(recorded()).resolves.toEqual(first);

    await service.regenerate(channelId, log);
    const regenerated = await recorded();
    expect(regenerated).not.toEqual(first);
    expect(regenerated).toEqual([expect.stringMatching(/^[0-9a-f]{16}$/)]);
  });

  it("plays release order from accepted dates, undated items last", async () => {
    const { db, channelId, service, log } = await setup({
      source: "release",
    });
    await db
      .insertInto("content_facts")
      .values([
        movieFacts("item-001", null, "2001"),
        movieFacts("item-002", null, "1999-05"),
        movieFacts("item-003", null, null),
      ])
      .execute();

    await service.ensureCoverage(channelId, log);

    const entries = await readScheduleEntries(db, channelId);
    expect(
      entries
        .slice(0, 3)
        .map((entry) => [entry.media_item_id, entry.playback_mode]),
    ).toEqual([
      ["item-002", "release"],
      ["item-001", "release"],
      ["item-003", "release"],
    ]);
  });

  it("plays a chronological collection in membership position order, not item ID order", async () => {
    const { db, channelId, collectionId, service, log } = await setup();
    // Rows go in by item ID, but their positions order them 3, 1, 2.
    await db.deleteFrom("media_collection_items").execute();
    await db
      .insertInto("media_collection_items")
      .values(
        [
          ["item-001", 1],
          ["item-002", 2],
          ["item-003", 0],
        ].map(([mediaItemId, position]) => ({
          media_collection_id: collectionId,
          media_item_id: mediaItemId as string,
          position: position as number,
          created_at: T0,
        })),
      )
      .execute();

    await service.ensureCoverage(channelId, log);

    const entries = await readScheduleEntries(db, channelId);
    expect(entries.slice(0, 4).map((entry) => entry.media_item_id)).toEqual([
      "item-003",
      "item-001",
      "item-002",
      "item-003",
    ]);
  });

  it("stores random progress as the index after the last entry", async () => {
    const { db, channelId, service, log } = await setup({ source: "random" });

    await service.ensureCoverage(channelId, log);

    const entries = await readScheduleEntries(db, channelId);
    expect(entries.map((entry) => entry.playback_index)).toEqual(
      entries.map((_, index) => index),
    );
    await expect(readProgress(db)).resolves.toMatchObject([
      {
        playback_mode: "random",
        last_media_item_id: null,
        last_position: null,
        next_selection_index: entries.length,
      },
    ]);
  });

  it("repeats a single item without collection progress", async () => {
    const { db, channelId, service, log } = await setup({
      source: "media_item",
    });

    await service.ensureCoverage(channelId, log);

    const entries = await readScheduleEntries(db, channelId);
    expect(new Set(entries.map((entry) => entry.media_item_id))).toEqual(
      new Set(["item-001"]),
    );
    expect(entries[0]).toMatchObject({
      media_collection_id: null,
      playback_mode: null,
      playback_index: null,
    });
    await expect(readProgress(db)).resolves.toEqual([]);
  });

  it("covers through a requested instant beyond the horizon", async () => {
    const { db, channelId, service, log } = await setup();
    const through = T0 + SCHEDULE_HORIZON_MS + 24 * HOUR;

    await service.ensureCoverage(channelId, log, through);

    const state = await readState(db, channelId);
    expect(state?.last_generated_through).toBeGreaterThanOrEqual(through);
  });

  it.each([
    ["before now", T0 - HOUR],
    ["at now", T0],
    ["inside the horizon", T0 + HOUR],
  ])(
    "still covers the full horizon when the requested instant is %s",
    async (_, through) => {
      const { db, channelId, clock, service, log } = await setup();

      await expect(
        service.ensureCoverage(channelId, log, through),
      ).resolves.toEqual(covered(1));

      const state = await readState(db, channelId);
      expect(state?.last_generated_through).toBeGreaterThanOrEqual(
        T0 + SCHEDULE_HORIZON_MS,
      );
      clock.advance(MINUTE);
      await expect(service.ensureCoverage(channelId, log)).resolves.toEqual(
        covered(1),
      );
    },
  );

  it.each([0, -1, 1.5])(
    "rejects a chunk size of %s, which could never make progress",
    async (entriesPerTransaction) => {
      const { db } = await openTestDatabase();

      expect(() => new ScheduleService(db, { entriesPerTransaction })).toThrow(
        RangeError,
      );
    },
  );

  it("writes nothing when coverage already reaches the target", async () => {
    const { db, channelId, clock, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    const entries = await readScheduleEntries(db, channelId);
    const state = await readState(db, channelId);
    clock.advance(MINUTE);

    const result = await service.ensureCoverage(channelId, log);

    expect(result).toEqual(covered(1));
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual(entries);
    await expect(readState(db, channelId)).resolves.toEqual(state);
  });

  it("extends coverage as time advances without changing existing entries", async () => {
    const { db, channelId, clock, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    const before = await readScheduleEntries(db, channelId);
    clock.advance(6 * HOUR);

    const result = await service.ensureCoverage(channelId, log);

    expect(result).toEqual(covered(2));
    const after = await readScheduleEntries(db, channelId);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.length).toBeGreaterThan(before.length);
    expectContiguous(after);
    const state = await readState(db, channelId);
    expect(state).toMatchObject({
      anchor_time: T0,
      next_sequence_number: after.length,
      last_generated_through: after.at(-1)!.ends_at,
      updated_at: T0 + 6 * HOUR,
    });
    expect(state!.last_generated_through).toBeGreaterThanOrEqual(
      T0 + 6 * HOUR + SCHEDULE_HORIZON_MS,
    );
    expect(after[before.length]).toMatchObject({
      created_at: T0 + 6 * HOUR,
      playback_index: (before.at(-1)!.playback_index! + 1) % 3,
    });
  });

  it("extends in bounded chunks, one revision per chunk", async () => {
    // Ten-hour items need eight entries to cover 72 hours: chunks of 3, 3, and 2.
    const { db, channelId, service, log } = await setup(
      { items: [{ durationMs: 10 * HOUR }] },
      3,
    );

    const result = await service.ensureCoverage(channelId, log);

    expect(result).toEqual(covered(3));
    const entries = await readScheduleEntries(db, channelId);
    expect(entries).toHaveLength(8);
    expectContiguous(entries);
    expect(entries.map((entry) => entry.id)).toEqual(
      entries.map((_, index) => `entry-${String(index + 1).padStart(3, "0")}`),
    );
  });

  it("rolls back entries, progress, and state together when a write fails", async () => {
    const { db, channelId, service, log } = await setup();
    // Fails the state write, which follows the entry and progress writes.
    await sql`
      create trigger fail_state_write before insert on channel_schedule_states
      begin select raise(abort, 'injected failure'); end
    `.execute(db);

    await expect(service.ensureCoverage(channelId, log)).rejects.toThrow(
      /injected failure/,
    );

    await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
    await expect(readProgress(db)).resolves.toEqual([]);
    await expect(readState(db, channelId)).resolves.toBeUndefined();
  });

  it("serializes concurrent ensures on one connection", async () => {
    const { db, channelId, service, log } = await setup();

    const results = await Promise.all([
      service.ensureCoverage(channelId, log),
      service.ensureCoverage(channelId, log),
    ]);

    expect(results).toEqual([covered(1), covered(1)]);
    const state = await readState(db, channelId);
    expect(state?.next_sequence_number).toBe(
      (await readScheduleEntries(db, channelId)).length,
    );
  });

  it("keeps entries unique and non-overlapping when two connections race", async () => {
    const dataDirectory = await createTemporaryDirectory();
    const a = (await openTestDatabase(dataDirectory)).db;
    const b = (await openTestDatabase(dataDirectory)).db;
    const { channelId } = await seedScheduleScenario(a, {
      items: EPISODES,
      source: "chronological",
    });
    const barrier = createBarrier();
    const serviceA = new ScheduleService(a, {
      now: () => T0,
      createId: sequentialIds("a"),
      transactionHooks: { afterBegin: () => barrier.wait() },
    });
    // B releases A on its first busy attempt, so A commits while B retries.
    const serviceB = new ScheduleService(b, {
      now: () => T0,
      createId: sequentialIds("b"),
      transactionHooks: { onBusy: () => barrier.release() },
    });

    const first = serviceA.ensureCoverage(channelId, recordingLog());
    await barrier.reached;
    const second = await serviceB
      .ensureCoverage(channelId, recordingLog())
      .catch((error: unknown) => error);
    barrier.release();

    await expect(first).resolves.toEqual(covered(1));
    if (second instanceof WriteAuthorityBusyError) {
      expect(second.retryable).toBe(true);
    } else {
      expect(second).toEqual(covered(1));
    }
    const entries = await readScheduleEntries(a, channelId);
    expect(entries.every((entry) => entry.id.startsWith("a-"))).toBe(true);
    expectContiguous(entries);
  });

  it("never moves generation earlier when the clock steps backward", async () => {
    const { db, channelId, clock, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    clock.set(T0 + 2 * HOUR);
    await service.ensureCoverage(channelId, log);
    const before = await readScheduleEntries(db, channelId);
    clock.set(T0 + HOUR);

    // Requests more coverage, so the stepped-back call must write.
    const result = await service.ensureCoverage(
      channelId,
      log,
      T0 + 2 * HOUR + SCHEDULE_HORIZON_MS + 24 * HOUR,
    );

    expect(result).toEqual(covered(3));
    const after = await readScheduleEntries(db, channelId);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[before.length]?.created_at).toBe(T0 + 2 * HOUR);
    await expect(readState(db, channelId)).resolves.toMatchObject({
      updated_at: T0 + 2 * HOUR,
    });
    expect(log.lines).toEqual([
      {
        level: "warn",
        fields: { channelId, now: T0 + HOUR, effectiveNow: T0 + 2 * HOUR },
        message: expect.stringMatching(/clock/i),
      },
    ]);
  });

  it("reports where coverage ends, whether or not it wrote", async () => {
    const { db, channelId, clock, service, log } = await setup();

    const first = await service.ensureCoverage(channelId, log);
    clock.advance(MINUTE);
    const second = await service.ensureCoverage(channelId, log);

    const state = await readState(db, channelId);
    expect(first).toEqual({
      kind: "covered",
      scheduleRevision: 1,
      generatedThrough: state?.last_generated_through,
    });
    expect(second).toEqual(first);
  });

  it("rejects a requested instant beyond the request limit without writing", async () => {
    const { db, channelId, service, log } = await setup();

    await expect(
      service.ensureCoverage(
        channelId,
        log,
        T0 + SCHEDULE_REQUEST_LIMIT_MS + 1,
      ),
    ).resolves.toEqual({
      kind: "through_out_of_range",
      latestThrough: T0 + SCHEDULE_REQUEST_LIMIT_MS,
    });
    await expect(readState(db, channelId)).resolves.toBeUndefined();

    await expect(
      service.ensureCoverage(channelId, log, T0 + SCHEDULE_REQUEST_LIMIT_MS),
    ).resolves.toEqual(covered(1));
  });

  it("reports a missing channel", async () => {
    const { service, log } = await setup();

    await expect(service.ensureCoverage("missing", log)).resolves.toEqual({
      kind: "channel_not_found",
    });
  });

  it.each([
    ["a disabled channel", { enabled: false }, { kind: "disabled" }],
    [
      "a channel without an assignment",
      { source: null },
      { kind: "unschedulable", reason: "no_programming_assignment" },
    ],
    [
      "a collection with no schedulable members",
      {
        items: [
          { durationMs: HOUR, status: "missing" as const },
          { durationMs: 500 },
        ],
      },
      { kind: "unschedulable", reason: "no_schedulable_media" },
    ],
    [
      "an empty collection",
      { items: [] },
      { kind: "unschedulable", reason: "no_schedulable_media" },
    ],
    [
      "an unschedulable single item",
      { source: "media_item" as const, items: [{ durationMs: 500 }] },
      { kind: "unschedulable", reason: "no_schedulable_media" },
    ],
  ])("writes nothing for %s", async (_, scenario, expected) => {
    const { db, channelId, service, log } = await setup(scenario);

    await expect(service.ensureCoverage(channelId, log)).resolves.toEqual(
      expected,
    );

    await expect(readState(db, channelId)).resolves.toBeUndefined();
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
    await expect(readProgress(db)).resolves.toEqual([]);
  });
});

describe("ScheduleService gap repair", () => {
  // Hour-long items cover a fresh horizon with exactly 72 entries, and random
  // progress advances by one per entry, so counts compare directly.
  const HOURLY_RANDOM = {
    items: [{ durationMs: HOUR }, { durationMs: HOUR }, { durationMs: HOUR }],
    source: "random" as const,
  };
  const FRESH_HORIZON_ENTRIES = SCHEDULE_HORIZON_MS / HOUR;
  const WEEK = 7 * 24 * HOUR;

  // Covers the horizon at T0 on a statement-counting database.
  async function coveredSetup(scenario: Partial<ScheduleScenarioOptions>) {
    const context = await setup(scenario);
    const counter = countQueries(context.db);
    const service = new ScheduleService(counter.db, {
      now: context.clock.now,
      createId: sequentialIds("entry"),
    });
    await service.ensureCoverage(context.channelId, context.log);
    const before = await readScheduleEntries(context.db, context.channelId);
    const stateBefore = (await readState(context.db, context.channelId))!;
    return { ...context, service, counter, before, stateBefore };
  }

  it("resumes a six-week lapse at the effective current time with a fresh horizon's work", async () => {
    const { db, channelId, clock, service, log, before, stateBefore } =
      await coveredSetup(HOURLY_RANDOM);
    const coveredUntil = stateBefore.last_generated_through;
    const later = T0 + 6 * WEEK + 30 * MINUTE;
    clock.set(later);

    const result = await service.ensureCoverage(channelId, log);

    expect(result).toEqual(covered(2));
    const after = await readScheduleEntries(db, channelId);
    const repaired = after.slice(before.length);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(repaired[0]).toMatchObject({
      starts_at: later,
      sequence_number: stateBefore.next_sequence_number,
    });
    expect(
      after.filter(
        (entry) => entry.starts_at >= coveredUntil && entry.starts_at < later,
      ),
    ).toEqual([]);
    expect(repaired).toHaveLength(FRESH_HORIZON_ENTRIES);
    expectContiguous(repaired);
    await expect(readProgress(db)).resolves.toMatchObject([
      { next_selection_index: 2 * FRESH_HORIZON_ENTRIES },
    ]);
    await expect(readState(db, channelId)).resolves.toMatchObject({
      anchor_time: T0,
      seed: stateBefore.seed,
      schedule_revision: 2,
      last_generated_through: later + SCHEDULE_HORIZON_MS,
      updated_at: later,
    });
    expect(log.lines).toEqual([
      {
        level: "warn",
        fields: {
          channelId,
          uncoveredFrom: coveredUntil,
          uncoveredUntil: later,
          deletedEntryCount: 0,
        },
        message: expect.stringMatching(/gap/i),
      },
    ]);
  });

  it("runs the same number of statements however long the lapse", async () => {
    // Measures one repair after a lapse of the given length.
    async function repairStatements(lapseMs: number) {
      const { channelId, clock, service, log, counter } =
        await coveredSetup(HOURLY_RANDOM);
      clock.set(T0 + SCHEDULE_HORIZON_MS + lapseMs);
      const start = counter.count();
      await service.ensureCoverage(channelId, log);
      return counter.count() - start;
    }

    const short = await repairStatements(4 * 24 * HOUR);
    const long = await repairStatements(6 * WEEK);

    expect(long).toBe(short);
  });

  it("repairs coverage that ends exactly at the effective current time", async () => {
    const { db, channelId, clock, service, log, stateBefore } =
      await coveredSetup(HOURLY_RANDOM);
    clock.set(stateBefore.last_generated_through);

    await expect(service.ensureCoverage(channelId, log)).resolves.toEqual(
      covered(2),
    );

    await expect(readState(db, channelId)).resolves.toMatchObject({
      last_generated_through:
        stateBefore.last_generated_through + SCHEDULE_HORIZON_MS,
    });
  });

  it("writes nothing for a lapsed channel that cannot be scheduled, then reports the true gap", async () => {
    const { db, channelId, clock, service, log, stateBefore } =
      await coveredSetup(HOURLY_RANDOM);
    const assignments = await db
      .selectFrom("programming_source_assignments")
      .selectAll()
      .execute();
    const members = await db
      .selectFrom("programming_assignment_members")
      .selectAll()
      .execute();
    await db.deleteFrom("programming_source_assignments").execute();
    clock.set(T0 + 2 * WEEK);

    const result = await service.ensureCoverage(channelId, log);

    expect(result).toEqual({
      kind: "unschedulable",
      reason: "no_programming_assignment",
    });
    await expect(readState(db, channelId)).resolves.toEqual(stateBefore);

    await db
      .insertInto("programming_source_assignments")
      .values(assignments)
      .execute();
    await db
      .insertInto("programming_assignment_members")
      .values(members)
      .execute();
    clock.set(T0 + 3 * WEEK);
    await service.ensureCoverage(channelId, log);

    expect(log.lines).toEqual([
      expect.objectContaining({
        level: "warn",
        fields: expect.objectContaining({
          uncoveredFrom: stateBefore.last_generated_through,
          uncoveredUntil: T0 + 3 * WEEK,
        }) as unknown,
      }),
    ]);
  });

  it("extends a channel whose coverage has not lapsed without repairing it", async () => {
    const { channelId, clock, service, log } =
      await coveredSetup(HOURLY_RANDOM);
    clock.advance(SCHEDULE_HORIZON_MS - HOUR);

    await expect(service.ensureCoverage(channelId, log)).resolves.toEqual(
      covered(2),
    );

    expect(log.lines).toEqual([]);
  });

  it("keeps a disabled channel's blocks, state, progress, and entries and stops extending", async () => {
    const { db, channelId, clock, service, log, before, stateBefore } =
      await coveredSetup(HOURLY_RANDOM);
    const progress = await readProgress(db);
    const blocks = await db
      .selectFrom("programming_blocks")
      .selectAll()
      .execute();
    await db.updateTable("channels").set({ enabled: 0 }).execute();
    clock.advance(SCHEDULE_HORIZON_MS - HOUR);

    const extending = await service.ensureCoverage(channelId, log);
    clock.set(T0 + 6 * WEEK);
    const lapsed = await service.ensureCoverage(channelId, log);

    expect(extending).toEqual({ kind: "disabled" });
    expect(lapsed).toEqual({ kind: "disabled" });
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual(before);
    await expect(readState(db, channelId)).resolves.toEqual(stateBefore);
    await expect(readProgress(db)).resolves.toEqual(progress);
    await expect(
      db.selectFrom("programming_blocks").selectAll().execute(),
    ).resolves.toEqual(blocks);
    expect(log.lines).toEqual([]);
  });
});

describe("ScheduleService.applyInputChange", () => {
  // Creates the scenario's collection assignment through the repository, as the assignment route does.
  function createBlock(
    db: Kysely<DatabaseSchema>,
    channelId: string,
    collectionId: string,
  ) {
    const assignments = new AssignmentRepository(db, {
      createId: () => "assignment-001",
    });
    return channelInputChange(channelId, "created", (trx, effectiveNow) =>
      assignments.create(
        trx,
        channelId,
        {
          name: null,
          participation: "default",
          playbackMode: "chronological",
          ordinaryStretch: { kind: "programs", count: 3 },
          marathonStretch: null,
          members: [{ kind: "collection", mediaCollectionId: collectionId }],
        },
        effectiveNow,
      ),
    );
  }

  it("commits the change with the first chunk, then completes coverage", async () => {
    const { db, channelId, collectionId, service, log } = await setup(
      { source: null, items: [{ durationMs: 10 * HOUR }] },
      3,
    );

    const value = await service.applyInputChange(
      log,
      "assignment_created",
      createBlock(db, channelId, collectionId),
    );

    expect(value).toMatchObject({
      kind: "created",
      assignment: { createdAt: T0 },
    });
    await expect(readScheduleEntries(db, channelId)).resolves.toHaveLength(3);
    await service.coverageCompleted();
    const entries = await readScheduleEntries(db, channelId);
    expect(entries).toHaveLength(8);
    expect(entries[0]?.starts_at).toBe(T0);
    expectContiguous(entries);
    await expect(readState(db, channelId)).resolves.toMatchObject({
      anchor_time: T0,
      schedule_revision: 3,
    });
    expect(log.lines).toEqual([
      {
        level: "info",
        fields: {
          channelId,
          reason: "assignment_created",
          result: covered(3),
        },
        message: expect.any(String),
      },
    ]);
  });

  it("reports a change to a channel's programming, and nothing else", async () => {
    const onProgrammingChanged = vi.fn();
    const { db, channelId, collectionId, log } = await setup({
      source: null,
      items: [{ durationMs: 10 * HOUR }],
    });
    const service = new ScheduleService(db, { onProgrammingChanged });

    await service.applyInputChange(log, "assignment_changed", async () => ({
      value: "refused",
      affectedChannelIds: [],
    }));
    await service.ensureCoverage(channelId, log);
    expect(onProgrammingChanged).not.toHaveBeenCalled();

    await service.applyInputChange(
      log,
      "assignment_created",
      createBlock(db, channelId, collectionId),
    );
    expect(onProgrammingChanged).toHaveBeenCalledOnce();
  });

  it("interrupts a channel the change names: replaces its airing entry from the effective time", async () => {
    const { db, channelId, clock, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    const before = await readState(db, channelId);
    const [airing] = await readScheduleEntries(db, channelId);
    log.lines.length = 0;
    clock.set(T0 + 5 * MINUTE);

    await service.applyInputChange(log, "media_removed", async () => ({
      value: undefined,
      affectedChannelIds: [channelId],
      interruptedChannelIds: [channelId],
    }));

    const entries = await readScheduleEntries(db, channelId);
    // Progress is restored from the deleted airing entry, so the rebuilt
    // schedule starts with the episode it was airing, from now.
    expect(entries[0]).toMatchObject({
      starts_at: T0 + 5 * MINUTE,
      media_item_id: airing?.media_item_id,
      playback_index: 0,
    });
    expect(entries.map((entry) => entry.id)).not.toContain(airing?.id);
    expectContiguous(entries);
    await expect(readState(db, channelId)).resolves.toMatchObject({
      schedule_revision: (before?.schedule_revision ?? 0) + 1,
    });
    expect(log.lines).toEqual([
      {
        level: "info",
        fields: expect.objectContaining({
          channelId,
          reason: "media_removed",
          interruptedFrom: T0,
          boundary: T0 + 5 * MINUTE,
        }),
        message: expect.any(String),
      },
    ]);
  });

  it("loads a collection once however many channels play it, after the change that wrote its members", async () => {
    const { db, channelId, collectionId, clock, log } = await setup();
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "second", number: "2", name: "Second" })
      .execute();
    await insertCollectionAssignment(db, {
      id: "second-assignment",
      channelId: "second",
    });
    let memberReads = 0;
    const counter = countQueries(db, (node) => {
      if (JSON.stringify(node).includes("is_passed_over")) memberReads += 1;
    });
    const service = new ScheduleService(counter.db, {
      now: clock.now,
      // Kept whole on a busy machine too: only one transaction shares reads.
      inputChangeMs: Infinity,
    });

    await service.applyInputChange(log, "membership_changed", async (trx) => {
      await loadCollectionMembers(trx, collectionId);
      await trx
        .deleteFrom("media_collection_items")
        .where("media_item_id", "=", "item-001")
        .execute();
      memberReads = 0;
      return { value: undefined, affectedChannelIds: [channelId, "second"] };
    });

    expect(memberReads).toBe(1);
    for (const id of [channelId, "second"]) {
      const entries = await readScheduleEntries(db, id);
      expect(entries.map((entry) => entry.media_item_id).slice(0, 3)).toEqual([
        "item-002",
        "item-003",
        "item-002",
      ]);
    }
  });

  it("reads what files hold once however many channels lost programs", async () => {
    const { db, channelId, clock, log } = await setup();
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id: "second", number: "2", name: "Second" })
      .execute();
    await insertCollectionAssignment(db, {
      id: "second-assignment",
      channelId: "second",
    });
    await db
      .insertInto("metadata_provider_refs")
      .values({ ...EPISODE_REF, media_item_id: "item-002" })
      .execute();
    let contentReads = 0;
    const counter = countQueries(db, (node) => {
      if (JSON.stringify(node).includes("movie_tmdb_id")) contentReads += 1;
    });
    const service = new ScheduleService(counter.db, {
      now: clock.now,
      // Kept whole on a busy machine too: only one transaction shares reads.
      inputChangeMs: Infinity,
    });
    const affectedChannelIds = [channelId, "second"];
    await service.applyInputChange(log, "membership_changed", async () => ({
      value: undefined,
      affectedChannelIds,
    }));
    const [first] = await readScheduleEntries(db, channelId);
    clock.set((first?.ends_at ?? 0) + 1);

    await service.applyInputChange(log, "membership_changed", async (trx) => {
      await trx
        .deleteFrom("media_collection_items")
        .where("media_item_id", "=", "item-002")
        .execute();
      return { value: undefined, affectedChannelIds };
    });

    // One of the program that left, and one of the collection's files.
    expect(contentReads).toBe(2);
  });

  it("rolls back the change when its first chunk fails", async () => {
    const { db, channelId, collectionId, service, log } = await setup({
      source: null,
    });
    await sql`
      create trigger fail_state_write before insert on channel_schedule_states
      begin select raise(abort, 'injected failure'); end
    `.execute(db);

    await expect(
      service.applyInputChange(
        log,
        "assignment_created",
        createBlock(db, channelId, collectionId),
      ),
    ).rejects.toThrow(/injected failure/);

    await expect(
      db.selectFrom("programming_source_assignments").selectAll().execute(),
    ).resolves.toEqual([]);
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
  });

  it("keeps the committed change when completing coverage later fails", async () => {
    const { db, channelId, collectionId, service, log } = await setup(
      { source: null, items: [{ durationMs: 10 * HOUR }] },
      3,
    );
    // The first chunk creates state; only the follow-up chunks update it.
    await sql`
      create trigger fail_state_update before update on channel_schedule_states
      begin select raise(abort, 'injected failure'); end
    `.execute(db);

    const value = await service.applyInputChange(
      log,
      "assignment_created",
      createBlock(db, channelId, collectionId),
    );

    await service.coverageCompleted();

    expect(value).toMatchObject({ kind: "created" });
    await expect(readScheduleEntries(db, channelId)).resolves.toHaveLength(3);
    expect(log.lines).toEqual([
      {
        level: "warn",
        fields: {
          channelId,
          reason: "assignment_created",
          err: expect.objectContaining({
            message: expect.stringMatching(/injected failure/),
          }),
        },
        message: expect.any(String),
      },
    ]);
  });

  it.each([
    ["a disabled channel", { enabled: false }],
    ["a source with no schedulable media", { items: [] }],
  ])(
    "commits the change without schedule state for %s",
    async (_, scenario) => {
      const { db, channelId, collectionId, service, log } = await setup({
        source: null,
        ...scenario,
      });

      const value = await service.applyInputChange(
        log,
        "assignment_created",
        createBlock(db, channelId, collectionId),
      );

      expect(value).toMatchObject({ kind: "created" });
      await expect(
        db.selectFrom("programming_source_assignments").select("id").execute(),
      ).resolves.toEqual([{ id: "assignment-001" }]);
      await expect(
        db.selectFrom("programming_blocks").select("id").execute(),
      ).resolves.toEqual([]);
      await expect(readState(db, channelId)).resolves.toBeUndefined();
      await expect(readScheduleEntries(db, channelId)).resolves.toEqual([]);
    },
  );

  it("never gives the change a time before the latest schedule mutation", async () => {
    const { channelId, clock, service, log } = await setup();
    clock.set(T0 + 2 * HOUR);
    await service.ensureCoverage(channelId, log);
    clock.set(T0 + HOUR);
    const seen: number[] = [];

    await service.applyInputChange(
      log,
      "assignment_created",
      async (_, now) => {
        seen.push(now);
        return { value: undefined, affectedChannelIds: [] };
      },
    );

    expect(seen).toEqual([T0 + 2 * HOUR]);
    expect(log.lines).toEqual([
      {
        level: "warn",
        fields: { now: T0 + HOUR, effectiveNow: T0 + 2 * HOUR },
        message: expect.stringMatching(/clock/i),
      },
    ]);
  });
});

describe("ScheduleService regeneration", () => {
  const ASSIGNMENT_ID = assignmentFixture.id;

  // Replaces the scenario assignment's settings through the repository, as the PATCH route does.
  function changeSource(channelId: string, settings: AssignmentSettings) {
    return channelInputChange(channelId, "updated", (trx, now) =>
      new AssignmentRepository(trx).update(
        trx,
        channelId,
        ASSIGNMENT_ID,
        settings,
        now,
      ),
    );
  }

  // Deletes the scenario assignment through the repository, as the DELETE route does.
  function deleteBlock(channelId: string) {
    return channelInputChange(channelId, "deleted", (trx) =>
      new AssignmentRepository(trx).delete(trx, channelId, ASSIGNMENT_ID),
    );
  }

  // The scenario collection played in a mode, three programs a turn.
  function playCollection(
    mediaCollectionId: string,
    playbackMode: "chronological" | "random",
  ): AssignmentSettings {
    return {
      name: null,
      participation: "default",
      playbackMode,
      ordinaryStretch: { kind: "programs", count: 3 },
      marathonStretch: null,
      members: [{ kind: "collection", mediaCollectionId }],
    };
  }

  // One single item on repeat.
  function playItem(member: Extract<MemberSource, { kind: "media_item" }>) {
    return {
      name: null,
      participation: "default",
      playbackMode: null,
      ordinaryStretch: { kind: "programs", count: 1 },
      marathonStretch: null,
      members: [member],
    } satisfies AssignmentSettings;
  }

  // Covers the horizon at T0, then moves the clock to `airingAt`.
  async function generatedSetup(
    airingAt: number,
    scenario: Partial<ScheduleScenarioOptions> = {},
  ) {
    const context = await setup(scenario);
    await context.service.ensureCoverage(context.channelId, context.log);
    const before = await readScheduleEntries(context.db, context.channelId);
    const stateBefore = (await readState(context.db, context.channelId))!;
    context.clock.set(airingAt);
    return { ...context, before, stateBefore };
  }

  // The info line one regeneration logs after its commit.
  function regenerationLine(fields: unknown) {
    return { level: "info", fields, message: expect.any(String) };
  }

  it("continues the airing turn's block and drops the blocks of deleted turns", async () => {
    // A turn is three programs: episodes 0–22, 22–45, and 45–69 minutes.
    const { db, channelId, service, log, before } = await generatedSetup(
      T0 + 30 * MINUTE,
    );
    const blockIds = [
      ...new Set(before.map((entry) => entry.programming_block_id)),
    ];

    await service.regenerate(channelId, log);

    const after = await readScheduleEntries(db, channelId);
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    // The third program still completes the first turn, in its block.
    expect(after[2]).toMatchObject({
      media_item_id: before[2]?.media_item_id,
      programming_block_id: blockIds[0],
    });
    expect(after[3]?.programming_block_id).not.toBe(blockIds[0]);
    const kept = await db
      .selectFrom("programming_blocks")
      .select("id")
      .where("id", "in", blockIds as string[])
      .execute();
    expect(kept).toEqual([{ id: blockIds[0] }]);
  });

  it("keeps the airing entry byte-for-byte and rebuilds from its end", async () => {
    // Episodes air 0–22, 22–45, and 45–69 minutes past T0.
    const { db, channelId, collectionId, service, log, before, stateBefore } =
      await generatedSetup(T0 + 30 * MINUTE);

    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection(collectionId, "random")),
    );

    const after = await readScheduleEntries(db, channelId);
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    expect(after[2]).toMatchObject({
      starts_at: T0 + 45 * MINUTE,
      sequence_number: stateBefore.next_sequence_number,
      playback_mode: "random",
      playback_index: 0,
    });
    expectContiguous(after);
    await expect(readState(db, channelId)).resolves.toMatchObject({
      anchor_time: T0,
      seed: stateBefore.seed,
      schedule_revision: 2,
      updated_at: T0 + 30 * MINUTE,
    });
    expect(log.lines).toEqual([
      regenerationLine({
        channelId,
        reason: "assignment_changed",
        boundary: T0 + 45 * MINUTE,
        deletedEntryCount: before.length - 2,
        insertedEntryCount: after.length - 2,
        result: covered(2),
      }),
    ]);
  });

  it("starts at the effective current time when no entry covers it", async () => {
    const later = T0 + SCHEDULE_HORIZON_MS + 10 * HOUR;
    const { db, channelId, collectionId, service, log, before } =
      await generatedSetup(later);

    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection(collectionId, "random")),
    );

    const after = await readScheduleEntries(db, channelId);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after[before.length]).toMatchObject({
      starts_at: later,
      playback_mode: "random",
    });
    const coveredUntil = before.at(-1)?.ends_at;
    expect(log.lines).toEqual([
      {
        level: "warn",
        fields: {
          channelId,
          uncoveredFrom: coveredUntil,
          uncoveredUntil: later,
          deletedEntryCount: 0,
        },
        message: expect.stringMatching(/gap/i),
      },
      regenerationLine(
        expect.objectContaining({ boundary: later, deletedEntryCount: 0 }),
      ),
    ]);
  });

  it("reports no gap repair on a disabled channel whose coverage lapsed", async () => {
    const later = T0 + SCHEDULE_HORIZON_MS + 10 * HOUR;
    const { db, channelId, collectionId, service, log } =
      await generatedSetup(later);
    await db.updateTable("channels").set({ enabled: 0 }).execute();

    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection(collectionId, "random")),
    );

    expect(log.lines.map((line) => line.level)).toEqual(["info"]);
  });

  it("restores ordered progress to the latest kept entry, never replaying from the anchor", async () => {
    // Four hourly items: the horizon ends on the last one, while at 2.5
    // hours the airing entry, the last one kept, is the third.
    const { db, channelId, collectionId, service, log } = await generatedSetup(
      T0 + 2.5 * HOUR,
      { items: Array.from({ length: 4 }, () => ({ durationMs: HOUR })) },
    );
    await expect(readProgress(db)).resolves.toEqual([
      expect.objectContaining({
        last_media_item_id: "item-004",
        last_position: 3,
      }),
    ]);

    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection(collectionId, "random")),
    );

    await expect(readProgress(db)).resolves.toEqual([
      expect.objectContaining({
        playback_mode: "chronological",
        last_media_item_id: "item-003",
        last_position: 2,
      }),
      expect.objectContaining({ playback_mode: "random" }),
    ]);
  });

  it("generates identical programming in chunks, after a restart, and after regeneration", async () => {
    const whole = await setup();
    await whole.service.ensureCoverage(whole.channelId, whole.log);
    const chunked = await setup({}, 7);
    await chunked.service.ensureCoverage(chunked.channelId, chunked.log);
    // A fresh service holds no state, as after a restart.
    const restarted = new ScheduleService(chunked.db, {
      now: chunked.clock.now,
      createId: sequentialIds("restarted"),
    });
    chunked.clock.set(T0 + 30 * MINUTE);
    await restarted.regenerate(chunked.channelId, chunked.log);

    const programming = async (db: Kysely<DatabaseSchema>) =>
      (await readScheduleEntries(db, channelFixture.id)).map(
        ({ media_item_id, starts_at, playback_index }) => ({
          media_item_id,
          starts_at,
          playback_index,
        }),
      );
    const expected = await programming(whole.db);
    expect(expected.length).toBeGreaterThan(7);
    // Regeneration covered a horizon from 30 minutes later, so it runs longer.
    expect((await programming(chunked.db)).slice(0, expected.length)).toEqual(
      expected,
    );
  });

  it("resumes a collection after another collection airs, without consuming its progress", async () => {
    const { db, channelId, collectionId, clock, service, log } =
      await generatedSetup(T0 + 30 * MINUTE);
    await db
      .insertInto("media_collections")
      .values({ id: "other", name: "Other", created_at: T0, updated_at: T0 })
      .execute();
    await db
      .insertInto("media_collection_items")
      .values({
        media_collection_id: "other",
        media_item_id: "item-001",
        position: 0,
        created_at: T0,
      })
      .execute();
    // Item 2 airs; the other collection takes over after it.
    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection("other", "chronological")),
    );
    // The other collection's item 1 airs from 45 minutes for 22 minutes.
    clock.set(T0 + 50 * MINUTE);

    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection(collectionId, "chronological")),
    );

    const after = await readScheduleEntries(db, channelId);
    expect(
      after
        .slice(0, 4)
        .map((entry) => [entry.media_collection_id, entry.media_item_id]),
    ).toEqual([
      [collectionId, "item-001"],
      [collectionId, "item-002"],
      ["other", "item-001"],
      // Continues after item 2, where this collection last aired.
      [collectionId, "item-003"],
    ]);
  });

  it("resumes chronological playback untouched by a random stretch", async () => {
    const { db, channelId, collectionId, clock, service, log } =
      await generatedSetup(T0 + 30 * MINUTE);
    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection(collectionId, "random")),
    );
    // The first random entry airs from 45 minutes for at least 22 minutes.
    clock.set(T0 + 50 * MINUTE);

    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection(collectionId, "chronological")),
    );

    const after = await readScheduleEntries(db, channelId);
    expect(after.slice(0, 4).map((entry) => entry.playback_mode)).toEqual([
      "chronological",
      "chronological",
      "random",
      "chronological",
    ]);
    expect(after[3]).toMatchObject({
      starts_at: after[2]?.ends_at,
      playback_index: 2,
      title: "Item 3",
    });
    // The deleted random stretch rewinds to its first deleted selection.
    await expect(readProgress(db)).resolves.toEqual([
      expect.objectContaining({ playback_mode: "chronological" }),
      expect.objectContaining({
        playback_mode: "random",
        next_selection_index: 1,
      }),
    ]);
  });

  describe("membership changes while C, at position 2, airs", () => {
    const HOURLY = Array.from({ length: 6 }, () => ({ durationMs: HOUR }));

    // Plays [A, B, C, D] hourly; at 2.5 hours C airs, the last kept entry.
    async function fourMemberSetup() {
      const context = await setup({ items: HOURLY });
      await context.db
        .deleteFrom("media_collection_items")
        .where("position", ">=", 4)
        .execute();
      await context.service.ensureCoverage(context.channelId, context.log);
      context.clock.set(T0 + 2.5 * HOUR);
      return context;
    }

    it("falls back to C's position when [A, B, C, D] shrinks to [A, B] (2 mod 2 = 0)", async () => {
      const { db, channelId, collectionId, service, log } =
        await fourMemberSetup();

      await service.applyInputChange(
        log,
        "membership_changed",
        membershipChange(collectionId, ["item-001", "item-002"]),
      );

      const after = await readScheduleEntries(db, channelId);
      expect(after[3]).toMatchObject({
        starts_at: T0 + 3 * HOUR,
        playback_index: 0,
        media_item_id: "item-001",
      });
    });

    it("continues after C, not at its old position, when the collection is reordered to [C, A, D, B]", async () => {
      const { db, channelId, collectionId, service, log } =
        await fourMemberSetup();

      await service.applyInputChange(
        log,
        "membership_changed",
        membershipChange(collectionId, [
          "item-003",
          "item-001",
          "item-004",
          "item-002",
        ]),
      );

      const after = await readScheduleEntries(db, channelId);
      expect(after.slice(3, 6).map((entry) => entry.media_item_id)).toEqual([
        "item-001",
        "item-004",
        "item-002",
      ]);
    });

    it("continues at D, skipping nothing, when [A, B, C, D] grows to [A, B, C, D, E, F]", async () => {
      const { db, channelId, collectionId, service, log } =
        await fourMemberSetup();

      await service.applyInputChange(
        log,
        "membership_changed",
        membershipChange(collectionId, [
          "item-001",
          "item-002",
          "item-003",
          "item-004",
          "item-005",
          "item-006",
        ]),
      );

      const after = await readScheduleEntries(db, channelId);
      expect(after.slice(3, 6).map((entry) => entry.media_item_id)).toEqual([
        "item-004",
        "item-005",
        "item-006",
      ]);
    });
  });

  it("keeps the airing entry and its block as history when the assignment is deleted", async () => {
    const { db, channelId, service, log, before } = await generatedSetup(
      T0 + 30 * MINUTE,
    );

    await service.applyInputChange(
      log,
      "assignment_deleted",
      deleteBlock(channelId),
    );

    const after = await readScheduleEntries(db, channelId);
    expect(after).toEqual(before.slice(0, 2));
    await expect(
      db
        .selectFrom("programming_blocks")
        .select(["id", "assignment_id", "media_collection_id"])
        .execute(),
    ).resolves.toEqual([
      {
        id: before[0]?.programming_block_id,
        assignment_id: null,
        media_collection_id: before[0]?.media_collection_id,
      },
    ]);
    await expect(readState(db, channelId)).resolves.toMatchObject({
      last_generated_through: T0 + 45 * MINUTE,
      schedule_revision: 2,
    });
    await expect(service.ensureCoverage(channelId, log)).resolves.toEqual({
      kind: "unschedulable",
      reason: "no_programming_assignment",
    });
  });

  it("resumes after the airing entry when an assignment is created again", async () => {
    const { db, channelId, collectionId, service, log } = await generatedSetup(
      T0 + 30 * MINUTE,
    );
    await service.applyInputChange(
      log,
      "assignment_deleted",
      deleteBlock(channelId),
    );

    await service.applyInputChange(
      log,
      "assignment_created",
      channelInputChange(channelId, "created", (trx, now) =>
        new AssignmentRepository(trx).create(
          trx,
          channelId,
          playCollection(collectionId, "chronological"),
          now,
        ),
      ),
    );

    const after = await readScheduleEntries(db, channelId);
    expect(after[2]).toMatchObject({
      starts_at: T0 + 45 * MINUTE,
      playback_index: 2,
    });
    expectContiguous(after);
  });

  it("lets a collection be deleted after its assignment switched source, keeping blocks as history", async () => {
    const { db, channelId, collectionId, service, log } = await generatedSetup(
      T0 + 30 * MINUTE,
    );
    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(
        channelId,
        playItem({ kind: "media_item", mediaItemId: "item-001" }),
      ),
    );

    await expect(
      service.applyInputChange(
        log,
        "collection_deleted",
        deletionChange(collectionId),
      ),
    ).resolves.toEqual({ kind: "deleted" });

    const after = await readScheduleEntries(db, channelId);
    expect(after.every((entry) => entry.media_collection_id === null)).toBe(
      true,
    );
    // The playback index stays behind as history.
    expect(after[1]?.playback_index).toBe(1);
    await expect(
      db
        .selectFrom("programming_blocks")
        .select(["source_kind", "media_collection_id", "playback_mode"])
        .where("id", "=", after[0]?.programming_block_id ?? "")
        .executeTakeFirst(),
    ).resolves.toEqual({
      source_kind: "collection",
      media_collection_id: null,
      playback_mode: "chronological",
    });
  });

  it("deletes future entries and restores progress without generating on a disabled channel", async () => {
    const { db, channelId, collectionId, service, log } = await generatedSetup(
      T0 + 30 * MINUTE,
    );
    await db.updateTable("channels").set({ enabled: 0 }).execute();

    await service.applyInputChange(
      log,
      "assignment_changed",
      changeSource(channelId, playCollection(collectionId, "random")),
    );

    await expect(readScheduleEntries(db, channelId)).resolves.toHaveLength(2);
    await expect(readProgress(db)).resolves.toEqual([
      expect.objectContaining({
        playback_mode: "chronological",
        last_media_item_id: "item-002",
        last_position: 1,
      }),
    ]);
    await expect(readState(db, channelId)).resolves.toMatchObject({
      last_generated_through: T0 + 45 * MINUTE,
      schedule_revision: 2,
    });
    expect(log.lines).toEqual([
      regenerationLine(
        expect.objectContaining({
          insertedEntryCount: 0,
          result: { kind: "disabled" },
        }),
      ),
    ]);
  });

  it("rolls back the input change when regeneration fails", async () => {
    const { db, channelId, collectionId, service, log, before } =
      await generatedSetup(T0 + 30 * MINUTE);
    await sql`
      create trigger fail_entry_delete before delete on schedule_entries
      begin select raise(abort, 'injected failure'); end
    `.execute(db);

    await expect(
      service.applyInputChange(
        log,
        "assignment_changed",
        changeSource(channelId, playCollection(collectionId, "random")),
      ),
    ).rejects.toThrow(/injected failure/);

    await expect(
      db
        .selectFrom("programming_source_assignments")
        .select("playback_mode")
        .execute(),
    ).resolves.toEqual([{ playback_mode: "chronological" }]);
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual(before);
  });

  it.each(["regeneration", "extension"] as const)(
    "never overlaps or duplicates sequence numbers when %s takes write authority first",
    async (first) => {
      const dataDirectory = await createTemporaryDirectory();
      const a = (await openTestDatabase(dataDirectory)).db;
      const b = (await openTestDatabase(dataDirectory)).db;
      const { channelId, collectionId } = await seedScheduleScenario(a, {
        items: EPISODES,
        source: "chronological",
      });
      await new ScheduleService(a, { now: () => T0 }).ensureCoverage(
        channelId,
        recordingLog(),
      );
      const barrier = createBarrier();
      // A day later, so extension has work to do too.
      const now = () => T0 + 24 * HOUR + 30 * MINUTE;
      const serviceA = new ScheduleService(a, {
        now,
        createId: sequentialIds("a"),
        transactionHooks: { afterBegin: () => barrier.wait() },
      });
      // B releases A on its first busy attempt, so A commits while B retries.
      const serviceB = new ScheduleService(b, {
        now,
        createId: sequentialIds("b"),
        transactionHooks: { onBusy: () => barrier.release() },
      });
      const regenerate = (service: ScheduleService) =>
        service.applyInputChange(
          recordingLog(),
          "assignment_changed",
          changeSource(channelId, playCollection(collectionId, "random")),
        );
      const extend = (service: ScheduleService) =>
        service.ensureCoverage(channelId, recordingLog());
      const [runA, runB] =
        first === "regeneration" ? [regenerate, extend] : [extend, regenerate];

      const running = runA(serviceA);
      await barrier.reached;
      await Promise.resolve(runB(serviceB)).catch((error: unknown) => {
        if (!(error instanceof WriteAuthorityBusyError)) throw error;
      });
      barrier.release();
      await running;

      const entries = await readScheduleEntries(a, channelId);
      expectContiguous(entries);
      expect(new Set(entries.map((entry) => entry.sequence_number)).size).toBe(
        entries.length,
      );
    },
  );
});

describe("ScheduleService.regenerate", () => {
  it("rebuilds future entries from the boundary and reports coverage", async () => {
    const { db, channelId, clock, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    const before = await readScheduleEntries(db, channelId);
    clock.set(T0 + 30 * MINUTE);

    const result = await service.regenerate(channelId, log);

    expect(result).toEqual(covered(2));
    const after = await readScheduleEntries(db, channelId);
    expect(after.slice(0, 2)).toEqual(before.slice(0, 2));
    // Restored progress rebuilds identical programming.
    const programming = (entries: typeof before) =>
      entries.map(({ media_item_id, starts_at, ends_at }) => ({
        media_item_id,
        starts_at,
        ends_at,
      }));
    expect(programming(after.slice(0, before.length))).toEqual(
      programming(before),
    );
    expect(after[2]?.sequence_number).toBe(before.length);
    expect(log.lines).toEqual([
      {
        level: "info",
        fields: expect.objectContaining({
          channelId,
          reason: "manual",
          boundary: T0 + 45 * MINUTE,
          result: covered(2),
        }),
        message: expect.any(String),
      },
    ]);
  });

  it("keeps the ID of a program it schedules again at the same time, and of no other", async () => {
    const { db, channelId, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    const before = await readScheduleEntries(db, channelId);

    await service.regenerate(channelId, log);
    const same = await readScheduleEntries(db, channelId);
    // Without its second item, the third moves up: another file at one time,
    // and the same file at another.
    await db
      .deleteFrom("media_collection_items")
      .where("position", "=", 1)
      .execute();
    await service.regenerate(channelId, log);
    const changed = await readScheduleEntries(db, channelId);

    const ids = (entries: typeof before) => entries.map(({ id }) => id);
    expect(ids(same).slice(0, before.length)).toEqual(ids(before));
    expect(changed[0]?.id).toBe(before[0]?.id);
    expect(changed[1]?.media_item_id).toBe(before[2]?.media_item_id);
    expect(ids(before)).not.toContain(changed[1]?.id);
  });

  it("gives a program that now ends elsewhere a new ID", async () => {
    const { db, channelId, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    const before = (await readScheduleEntries(db, channelId))[1];
    await db
      .updateTable("media_items")
      .set({ duration_ms: (before?.duration_ms ?? 0) + MINUTE })
      .where("id", "=", before?.media_item_id ?? "")
      .execute();

    await service.regenerate(channelId, log);

    const after = (await readScheduleEntries(db, channelId))[1];
    expect(after).toMatchObject({
      media_item_id: before?.media_item_id,
      starts_at: before?.starts_at,
      ends_at: (before?.ends_at ?? 0) + MINUTE,
    });
    expect(after?.id).not.toBe(before?.id);
  });

  it("generates the first schedule for a channel without state", async () => {
    const { channelId, service, log } = await setup();

    await expect(service.regenerate(channelId, log)).resolves.toEqual(
      covered(1),
    );
  });

  it.each([
    ["a missing channel", "missing", { kind: "channel_not_found" }],
    ["a disabled channel", "disabled", { kind: "disabled" }],
  ] as const)("writes nothing for %s", async (_, variant, expected) => {
    const { db, channelId, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    const before = await readScheduleEntries(db, channelId);
    if (variant === "disabled") {
      await db.updateTable("channels").set({ enabled: 0 }).execute();
    }

    await expect(
      service.regenerate(variant === "missing" ? "missing" : channelId, log),
    ).resolves.toEqual(expected);
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual(before);
    expect(log.lines).toEqual([]);
  });

  it("rejects a requested instant beyond the request limit without writing", async () => {
    const { db, channelId, service, log } = await setup();
    await service.ensureCoverage(channelId, log);
    const before = await readScheduleEntries(db, channelId);

    await expect(
      service.regenerate(channelId, log, T0 + SCHEDULE_REQUEST_LIMIT_MS + 1),
    ).resolves.toEqual({
      kind: "through_out_of_range",
      latestThrough: T0 + SCHEDULE_REQUEST_LIMIT_MS,
    });
    await expect(readScheduleEntries(db, channelId)).resolves.toEqual(before);
  });
});

describe("ScheduleService.ensureAllEnabled", () => {
  // Adds another channel with an assignment of the scenario's collection.
  async function addChannel(
    db: Kysely<DatabaseSchema>,
    id: string,
    number: string,
    enabled: boolean,
  ) {
    await db
      .insertInto("channels")
      .values({ ...channelFixture, id, number, enabled: enabled ? 1 : 0 })
      .execute();
    await db
      .insertInto("programming_source_assignments")
      .values({ ...assignmentFixture, id: `assignment-${id}`, channel_id: id })
      .execute();
    await db
      .insertInto("programming_assignment_members")
      .values({
        ...assignmentMemberFixture,
        assignment_id: `assignment-${id}`,
        channel_id: id,
      })
      .execute();
  }

  it("covers the horizon for every enabled channel and skips disabled ones", async () => {
    const { db, channelId, service, log } = await setup();
    await addChannel(db, "channel-enabled", "70", true);
    await addChannel(db, "channel-disabled", "71", false);

    await service.ensureAllEnabled(log);

    for (const id of [channelId, "channel-enabled"]) {
      const state = await readState(db, id);
      expect(state?.last_generated_through).toBeGreaterThanOrEqual(
        T0 + SCHEDULE_HORIZON_MS,
      );
    }
    expect(await readState(db, "channel-disabled")).toBeUndefined();
    expect(await readScheduleEntries(db, "channel-disabled")).toEqual([]);
  });

  it("logs a channel's failure and still covers the rest", async () => {
    const { db, channelId, service, log } = await setup();
    await addChannel(db, "channel-enabled", "70", true);
    const failure = new Error("boom");
    const ensure = service.ensureCoverage.bind(service);
    vi.spyOn(service, "ensureCoverage").mockImplementation((id, ...rest) =>
      id === channelId ? Promise.reject(failure) : ensure(id, ...rest),
    );

    await expect(service.ensureAllEnabled(log)).resolves.toBeUndefined();

    expect(await readState(db, "channel-enabled")).toBeDefined();
    expect(log.lines).toContainEqual({
      level: "warn",
      fields: { channelId, err: failure },
      message: "Ensuring schedule coverage failed",
    });
  });

  it("logs, rather than throws, when listing enabled channels fails", async () => {
    const { db, service, log } = await setup();
    const failure = new Error("database unavailable");
    vi.spyOn(db, "selectFrom").mockImplementationOnce(() => {
      throw failure;
    });

    await expect(service.ensureAllEnabled(log)).resolves.toBeUndefined();

    expect(log.lines).toContainEqual({
      level: "warn",
      fields: { err: failure },
      message: "Listing enabled channels for schedule coverage failed",
    });
  });
});
