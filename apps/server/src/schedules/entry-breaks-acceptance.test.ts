// CLOCK-009: breaks are stored with their entries, survive or go with them in a
// regeneration, and are shortened by a cut written into their entry.
import { buildPlayoutTimeline } from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DatabaseSchema } from "../database/schema/database-schema.js";
import { runImmediateTransaction } from "../database/writes/immediate-transaction.js";
import { listPlayoutEntriesInWindow } from "../playout/persistence/playout-repository.js";
import { settleAiredCuts } from "../reservations/persistence/reservation-rows.js";
import { seedBreaks } from "../testing/break-fixtures.js";
import { collectionMember, replaceBucket } from "../testing/bucket-fixtures.js";
import { channelFixture } from "../testing/channel-fixtures.js";
import {
  FIXTURE_TIME,
  minutesAfterFixtureTime,
} from "../testing/catalog-fixtures.js";
import { manualClock } from "../testing/manual-clock.js";
import { sequentialIds } from "../testing/record-sources.js";
import { recordingLog } from "../testing/recording-log.js";
import {
  insertCollectionOfItems,
  readScheduleEntries,
  seedScheduleScenario,
} from "../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../testing/test-environment.js";
import {
  readClipProgress,
  readEntryBreaks,
} from "./persistence/breaks/entry-breaks.js";
import { ScheduleService } from "./schedule-service.js";

afterEach(cleanUpTestEnvironment);

const CHANNEL_ID = channelFixture.id;
const MINUTE = 60_000;
const at = minutesAfterFixtureTime;

/** Generates a channel's schedule of 22, 23 and 24-minute episodes with breaks. */
async function setup(
  entriesPerTransaction?: number,
  fillMore: (db: Kysely<DatabaseSchema>) => Promise<void> = async () => {},
) {
  const { db } = await openTestDatabase();
  const { channelId, itemIds } = await seedScheduleScenario(db, {
    items: [22, 23, 24].map((minutes) => ({ durationMs: minutes * MINUTE })),
    source: "chronological",
  });
  await seedBreaks(db, itemIds);
  await fillMore(db);
  const clock = manualClock(FIXTURE_TIME);
  const service = new ScheduleService(db, {
    now: clock.now,
    createId: sequentialIds("entry"),
    entriesPerTransaction,
  });
  const log = recordingLog();
  await service.ensureCoverage(channelId, log);
  return { db, channelId, clock, service, log };
}

/** Lists what airs and when, breaks included, without IDs or numbers. */
async function readAirings(db: Kysely<DatabaseSchema>, channelId: string) {
  const entries = await readScheduleEntries(db, channelId);
  const breaks = await readEntryBreaks(
    db,
    entries.map(({ id }) => id),
  );
  return entries.map((entry) => ({
    mediaItemId: entry.media_item_id,
    startsAt: entry.starts_at,
    endsAt: entry.ends_at,
    durationMs: entry.duration_ms,
    lastBreak: entry.last_break_media_item_ids,
    breaks: breaks.get(entry.id) ?? [],
  }));
}

/** Reads every stored shuffle in the order they moved. */
function readProgressRows(db: Kysely<DatabaseSchema>) {
  return db
    .selectFrom("channel_clip_progress")
    .selectAll()
    .orderBy("sequence_number")
    .orderBy("cycle_key")
    .execute();
}

describe("entries generated with breaks", () => {
  it("last as long as their media and their stored clips", async () => {
    const { db, channelId } = await setup();
    const airings = await readAirings(db, channelId);

    expect(airings[0]?.breaks.map(({ offsetMs }) => offsetMs)).toEqual([
      7 * MINUTE,
      15 * MINUTE,
      null,
    ]);
    for (const [index, { breaks, ...airing }] of airings.entries()) {
      const clipsMs = breaks
        .flatMap(({ clips }) => clips)
        .reduce((sum, { durationMs }) => sum + durationMs, 0);
      expect(clipsMs).toBeGreaterThan(0);
      expect(airing.endsAt - airing.startsAt).toBe(airing.durationMs + clipsMs);
      expect(airing.endsAt).toBe(airings[index + 1]?.startsAt ?? airing.endsAt);
    }
  });

  it("are the same in small chunks as in one, whatever the last one left", async () => {
    // Which break is nearest an hour depends on when the last program ended.
    const fillMore = async (db: Kysely<DatabaseSchema>) => {
      await insertCollectionOfItems(db, "ids", [8_000, 9_000, 10_000]);
      await insertCollectionOfItems(db, "bumpers", [5_000, 6_000]);
      await replaceBucket(db, CHANNEL_ID, "station_id", [
        collectionMember("ids"),
      ]);
      await replaceBucket(db, CHANNEL_ID, "bumper", [
        collectionMember("bumpers"),
      ]);
    };
    const whole = await setup(undefined, fillMore);
    const chunked = await setup(1, fillMore);

    await expect(readAirings(chunked.db, chunked.channelId)).resolves.toEqual(
      await readAirings(whole.db, whole.channelId),
    );
    await expect(readProgressRows(chunked.db)).resolves.toEqual(
      await readProgressRows(whole.db),
    );
  });
});

describe("a regeneration with breaks", () => {
  it("keeps the airing entry's breaks and gives the later ones the same clips each time", async () => {
    const { db, channelId, clock, service, log } = await setup();
    const before = await readAirings(db, channelId);
    const [airing] = await readScheduleEntries(db, channelId);
    const progressOf = async (sequenceNumber: number) =>
      (await readProgressRows(db)).filter(
        (row) => row.sequence_number === sequenceNumber,
      );
    const airingProgress = await progressOf(0);
    // In its first break.
    clock.set(at(8));

    for (const _ of ["once", "twice"]) {
      await service.regenerate(channelId, log);

      const after = await readAirings(db, channelId);
      // Coverage reaches a little further, since the clock has moved.
      expect(after.slice(0, before.length)).toEqual(before);
      const entries = await readScheduleEntries(db, channelId);
      expect(entries[0]).toEqual(airing);
      expect(entries[1]?.starts_at).toBe(airing?.ends_at);
      await expect(progressOf(0)).resolves.toEqual(airingProgress);
      // Nothing of the deleted entries is left beside the new ones.
      const numbers = new Set(entries.map((entry) => entry.sequence_number));
      expect(
        (await readProgressRows(db)).filter(
          (row) => !numbers.has(row.sequence_number),
        ),
      ).toEqual([]);
    }
    expect(
      (await readScheduleEntries(db, channelId))[1]?.sequence_number,
    ).toBeGreaterThan(before.length);
  });

  it("returns every shuffle to where the airing entry left it", async () => {
    const { db, channelId, clock, service, log } = await setup(1);
    const { db: early, channelId: earlyId } = await setup();
    await early
      .deleteFrom("schedule_entries")
      .where("sequence_number", ">", 0)
      .execute();
    await early
      .deleteFrom("channel_clip_progress")
      .where("sequence_number", ">", 0)
      .execute();
    await db.deleteFrom("programming_assignment_members").execute();
    clock.set(at(8));

    // With nothing left to play it only deletes.
    await service.regenerate(channelId, log);

    await expect(readScheduleEntries(db, channelId)).resolves.toHaveLength(1);
    const restored = await readClipProgress(db, channelId);
    expect(Object.keys(restored.shuffles).sort()).toEqual([
      "commercial",
      "promo",
    ]);
    expect(restored).toEqual(await readClipProgress(early, earlyId));
  });
});

describe("a cut written into an entry with breaks", () => {
  /** Expands the first entry as its rows stand, ended at `cut` when given one. */
  async function expandFirst(
    db: Kysely<DatabaseSchema>,
    channelId: string,
    cut?: number,
  ) {
    const [entry] = await listPlayoutEntriesInWindow(
      db,
      channelId,
      FIXTURE_TIME,
      FIXTURE_TIME + 1,
    );
    const breaks = (await readEntryBreaks(db, [entry.id])).get(entry.id) ?? [];
    return buildPlayoutTimeline({
      window: { start: entry.startsAt, end: entry.endsAt },
      entries: [
        {
          ...entry,
          endsAt: cut ?? entry.endsAt,
          breaks: breaks.map(({ offsetMs, clips }) => ({
            offsetMs,
            clips: clips.map(({ mediaItemId, ...clip }) => ({
              ...clip,
              mediaItemId: mediaItemId ?? "",
              title: mediaItemId ?? "",
              media: entry.media,
            })),
          })),
        },
      ],
      channelId,
      scheduleRevision: 1,
      anchorTime: entry.startsAt,
      reservations: [],
    });
  }

  it("leaves what aired as it was, and no break row past it", async () => {
    const { db, channelId } = await setup();
    const whole = await expandFirst(db, channelId);
    // Every instant something starts at, and one inside each.
    const cuts = whole.flatMap(({ startsAt }) => [startsAt, startsAt + 1_000]);
    expect(whole.filter(({ type }) => type === "clip").length).toBeGreaterThan(
      9,
    );

    // Each earlier than the one before, so one entry takes them all.
    for (const cut of cuts.slice(1).reverse()) {
      const before = await expandFirst(db, channelId, cut);
      const { duration_ms } = (await readScheduleEntries(db, channelId))[0];

      await runImmediateTransaction(db, (trx) =>
        settleAiredCuts(
          trx,
          [{ channelId, startsAt: cut, endsAt: at(10_000) }],
          at(60),
        ),
      );

      const [entry] = await readScheduleEntries(db, channelId);
      const breaks =
        (await readEntryBreaks(db, [entry.id])).get(entry.id) ?? [];
      await expect(expandFirst(db, channelId)).resolves.toEqual(before);
      expect(entry.ends_at).toBe(cut);
      if (breaks.length > 0) expect(entry.duration_ms).toBe(duration_ms);
      expect(breaks.flatMap(({ clips }) => clips)).toHaveLength(
        before.filter(({ type }) => type === "clip").length,
      );
      const rows = await db
        .selectFrom("schedule_entry_breaks")
        .select("position")
        .where("schedule_entry_id", "=", entry.id)
        .execute();
      expect(rows).toHaveLength(breaks.length);
    }
  });
});
