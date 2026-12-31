// CLOCK-011: the coordinator revalidates an entry's items by position and
// content, because an entry can keep its ID while its breaks change (ADR 0025).
import type { TransitionCandidate } from "@krazitv/signal";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { ImmediateTransactionHooks } from "../../database/writes/immediate-transaction.js";
import { PlayoutService } from "../../playout/playout-service.js";
import { ScheduleService } from "../../schedules/schedule-service.js";
import { BREAK_CLIPS } from "../../testing/break-inputs.js";
import {
  FIXTURE_TIME,
  minutesAfterFixtureTime,
} from "../../testing/catalog-fixtures.js";
import { holdWriteAuthority } from "../../testing/hold-write-authority.js";
import { manualClock } from "../../testing/manual-clock.js";
import { sequentialIds } from "../../testing/record-sources.js";
import { recordingLog } from "../../testing/recording-log.js";
import {
  insertCollectionOfItems,
  readScheduleEntries,
  seedScheduleScenario,
} from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  createTemporaryDirectory,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { itemCandidate } from "../../testing/transition-candidates.js";
import { ChannelRepository } from "../repository/channel-repository.js";
import { SignalPlayoutAdapter } from "./signal-playout-adapter.js";
import { SqliteTransitionCoordinator } from "./sqlite-transition-coordinator.js";

vi.mock(
  "../../schedules/persistence/programming-inputs.js",
  async (importOriginal) => {
    const { withBreaks } = await import("../../testing/break-inputs.js");
    const original =
      await importOriginal<
        typeof import("../../schedules/persistence/programming-inputs.js")
      >();
    return {
      loadProgrammingInputs: withBreaks(original.loadProgrammingInputs),
    };
  },
);

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const at = minutesAfterFixtureTime;

/** Generates three episodes with breaks at 7 and 15 minutes in and after each. */
async function setup() {
  const dataDirectory = await createTemporaryDirectory();
  const { db } = await openTestDatabase(dataDirectory);
  const { channelId } = await seedScheduleScenario(db, {
    items: [22, 23, 24].map((minutes) => ({ durationMs: minutes * MINUTE })),
    source: "chronological",
  });
  await insertCollectionOfItems(db, "ads", BREAK_CLIPS.ads);
  await insertCollectionOfItems(db, "promos", BREAK_CLIPS.promos);
  const clock = manualClock(FIXTURE_TIME);
  const schedules = new ScheduleService(db, {
    now: clock.now,
    createId: sequentialIds("entry"),
  });
  const log = recordingLog();
  await schedules.ensureCoverage(channelId, log);
  const adapter = new SignalPlayoutAdapter(
    new PlayoutService(db, schedules),
    new ChannelRepository(db),
    log,
    "UTC",
  );
  /** Reads the item airing at an instant as a worker is given it. */
  const itemAt = async (instant: number) => {
    const current = await adapter.getCurrent(channelId, instant);
    if (current.status !== "current" || current.item.kind !== "program") {
      throw new Error("no program or clip airs then");
    }
    return current.item;
  };
  /** Commits a prepared item on the coordinator, by default over the same connection. */
  const commitCandidate = (
    candidate: TransitionCandidate,
    transactionHooks?: ImmediateTransactionHooks,
    on: Kysely<DatabaseSchema> = db,
  ) =>
    new SqliteTransitionCoordinator(on, clock.now, {
      writeAuthorityWaitMs: 2_000,
      transactionHooks,
    }).commitPreparedTransition(candidate, vi.fn());
  /** Prepares the item airing at an instant and returns how to commit it. */
  const prepareAt = async (instant: number) => {
    const item = await itemAt(instant);
    return {
      item,
      commit: (
        transactionHooks?: ImmediateTransactionHooks,
        on?: Kysely<DatabaseSchema>,
      ) => commitCandidate(itemCandidate(item), transactionHooks, on),
    };
  };
  /** Reserves half an hour that interrupts whatever airs as it starts. */
  const interruptAt = (startsAt: number) =>
    db
      .insertInto("reservations")
      .values({
        id: "special",
        channel_id: channelId,
        starts_at: startsAt,
        ends_at: startsAt + 30 * MINUTE,
        end_kind: "explicit",
        source_kind: "media_items",
        media_collection_id: null,
        playback_mode: null,
        interrupts: 1,
        created_at: FIXTURE_TIME,
        updated_at: FIXTURE_TIME,
      })
      .execute();
  return {
    db,
    dataDirectory,
    channelId,
    clock,
    schedules,
    log,
    itemAt,
    prepareAt,
    commitCandidate,
    interruptAt,
  };
}

/** The cursor of a prepared program or clip, for a case that changes part of it. */
function programCursor({ cursor }: TransitionCandidate) {
  if (cursor.kind !== "program") throw new Error("not a program or clip");
  return cursor;
}

/** What a prepared program or clip airs, for a case that changes part of it. */
function contentOf({ content }: TransitionCandidate) {
  if (content === null) throw new Error("off-air time airs no file");
  return content;
}

describe("SqliteTransitionCoordinator in an entry with breaks", () => {
  it("commits each item from its own start until its own end", async () => {
    const { clock, itemAt, prepareAt } = await setup();
    const { endsAt } = await itemAt(at(0));

    for (let start = endsAt; start < at(20);) {
      const { item, commit } = await prepareAt(start);
      expect(item.startsAt).toBe(start);
      for (const [now, outcome] of [
        [start - 1, "stale"],
        [start, "committed"],
        [item.endsAt - 1, "committed"],
        [item.endsAt, "stale"],
      ] as const) {
        clock.set(now);
        await expect(commit()).resolves.toBe(outcome);
      }
      start = item.endsAt;
    }
  });

  it.each<[string, (prepared: TransitionCandidate) => TransitionCandidate]>([
    [
      "entry",
      (c) => ({
        ...c,
        cursor: { ...programCursor(c), scheduleEntryId: "entry-002" },
      }),
    ],
    [
      "position",
      (c) => ({
        ...c,
        cursor: {
          ...programCursor(c),
          position: programCursor(c).position - 1,
        },
      }),
    ],
    ["start", (c) => ({ ...c, startsAt: c.startsAt - 1_000 })],
    ["end", (c) => ({ ...c, endsAt: c.endsAt + 1_000 })],
    [
      "file",
      (c) => ({ ...c, content: { ...contentOf(c), mediaItemId: "item-002" } }),
    ],
    [
      "offset",
      (c) => ({ ...c, content: { ...contentOf(c), startOffsetMs: 0 } }),
    ],
  ])(
    "refuses a segment that differs from the one airing only in its %s",
    async (_difference, change) => {
      const { clock, prepareAt, commitCandidate } = await setup();
      // The show's second segment, seven minutes into its file.
      const { item } = await prepareAt(at(14));
      expect(item).toMatchObject({
        mediaItemId: "item-001",
        startOffsetMs: 7 * MINUTE,
      });
      const prepared = itemCandidate(item);
      clock.set(item.startsAt);

      await expect(commitCandidate(change(prepared))).resolves.toBe("stale");
      await expect(commitCandidate(prepared)).resolves.toBe("committed");
    },
  );

  it("keeps the airing entry's next clip through a regeneration", async () => {
    const { clock, channelId, schedules, log, prepareAt } = await setup();
    // In the first break, with the clip after it prepared.
    const first = await prepareAt(at(7));
    const next = await prepareAt(first.item.endsAt);
    clock.set(first.item.endsAt - 1_000);

    await schedules.regenerate(channelId, log);

    clock.set(next.item.startsAt);
    await expect(next.commit()).resolves.toBe("committed");
  });

  it("refuses a later entry's clip that a regeneration replaced under the same entry ID, and keeps its show", async () => {
    const { db, clock, channelId, schedules, log, prepareAt } = await setup();
    const [, second] = await readScheduleEntries(db, channelId);
    if (second === undefined) throw new Error("no second entry");
    const segment = await prepareAt(second.starts_at);
    const clip = await prepareAt(segment.item.endsAt);
    // The ads start over, so the regenerated breaks hold others as long.
    await db.deleteFrom("channel_clip_progress").execute();
    clock.set(at(1));

    await schedules.regenerate(channelId, log);

    const replaced = await prepareAt(segment.item.endsAt);
    expect(replaced.item).toMatchObject({
      scheduleEntryId: second.id,
      position: clip.item.position,
      startsAt: clip.item.startsAt,
      endsAt: clip.item.endsAt,
    });
    expect(replaced.item.mediaItemId).not.toBe(clip.item.mediaItemId);
    clock.set(segment.item.startsAt);
    await expect(segment.commit()).resolves.toBe("committed");
    clock.set(clip.item.startsAt);
    await expect(clip.commit()).resolves.toBe("stale");
    await expect(replaced.commit()).resolves.toBe("committed");
  });

  it("keeps a segment whose show went missing after it was prepared", async () => {
    const { db, clock, itemAt, prepareAt } = await setup();
    const segment = await prepareAt(at(14));
    expect(segment.item.startOffsetMs).toBe(7 * MINUTE);
    await db
      .updateTable("media_items")
      .set({ status: "missing" })
      .where("id", "=", segment.item.mediaItemId)
      .execute();
    clock.set(segment.item.startsAt);

    await expect(segment.commit()).resolves.toBe("committed");
    await expect(itemAt(segment.item.startsAt)).resolves.toMatchObject({
      mediaPath: segment.item.mediaPath,
      endsAt: segment.item.endsAt,
    });
  });

  it("refuses a clip prepared before a cut shortened it, and airs it shortened", async () => {
    const { clock, prepareAt, interruptAt } = await setup();
    const whole = await prepareAt(at(7));
    await interruptAt(whole.item.startsAt + 10_000);
    const shortened = await prepareAt(at(7));
    clock.set(whole.item.startsAt);

    expect(shortened.item.endsAt).toBe(whole.item.startsAt + 10_000);
    await expect(whole.commit()).resolves.toBe("stale");
    await expect(shortened.commit()).resolves.toBe("committed");
  });

  it("refuses a clip a cut left 1 s long once the write lock came after its end", async () => {
    const { dataDirectory, clock, db, prepareAt, interruptAt } = await setup();
    const { startsAt } = (await prepareAt(at(7))).item;
    await interruptAt(startsAt + 1_000);
    const { item, commit } = await prepareAt(startsAt);
    expect(item.endsAt - item.startsAt).toBe(1_000);
    clock.set(startsAt);
    const { db: other } = await openTestDatabase(dataDirectory);
    const held = await holdWriteAuthority(db);
    try {
      const outcome = commit(
        {
          onBusy: async () => {
            clock.set(item.endsAt);
            await held.release();
          },
        },
        other,
      );
      await expect(outcome).resolves.toBe("stale");
    } finally {
      await held.release();
    }
  });
});
