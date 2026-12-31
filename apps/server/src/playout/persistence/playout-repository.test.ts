import type { PlayoutEntry } from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  FIXTURE_TIME,
  titledItemFixture,
} from "../../testing/catalog-fixtures.js";
import { channelFixture } from "../../testing/channel-fixtures.js";
import { PROBE_RESULT } from "../../testing/discovery-fixtures.js";
import {
  insertScheduleEntries,
  seedScheduleScenario,
} from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import type { SourceHints } from "../../source-hints/contracts.js";
import {
  findEntryStartsAt,
  listPlayoutEntriesAround,
  listPlayoutEntriesInWindow,
  listReservedTimeRanges,
} from "./playout-repository.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const T0 = FIXTURE_TIME;
const OTHER_CHANNEL_ID = "channel-other";
const SOURCE_HINTS: SourceHints = {
  interlaced: false,
  shape: "4:3",
  playSafe: false,
};
const SOURCE_FACTS = { video: PROBE_RESULT.video, audio: PROBE_RESULT.audio };

// Three contiguous entries, a gap, then one entry whose sequence number jumps
// as it would after a regeneration. Entry 1's media is missing with no audio
// fact; entry 2's is audio-only. Only entry 0's media has source facts and
// hints. A second channel airs during the gap and after the last entry, so any
// query that drops its channel filter returns the wrong rows.
async function setup() {
  const { db } = await openTestDatabase();
  const { channelId, itemIds } = await seedScheduleScenario(db, {
    items: [
      {
        durationMs: 22 * MINUTE,
        sourceFacts: SOURCE_FACTS,
        sourceHints: SOURCE_HINTS,
      },
      { durationMs: 23 * MINUTE, status: "missing", hasAudio: null },
      { durationMs: 24 * MINUTE, hasVideo: false },
    ],
    source: "chronological",
  });
  const [first, second, third] = itemIds as [string, string, string];
  await insertScheduleEntries(db, [
    {
      mediaItemId: first,
      startsAt: T0,
      endsAt: T0 + 22 * MINUTE,
      sequenceNumber: 0,
    },
    {
      mediaItemId: second,
      startsAt: T0 + 22 * MINUTE,
      endsAt: T0 + 45 * MINUTE,
      sequenceNumber: 1,
    },
    {
      mediaItemId: third,
      startsAt: T0 + 45 * MINUTE,
      endsAt: T0 + 69 * MINUTE,
      sequenceNumber: 2,
    },
    {
      mediaItemId: first,
      startsAt: T0 + 80 * MINUTE,
      endsAt: T0 + 102 * MINUTE,
      sequenceNumber: 7,
    },
  ]);
  await db
    .insertInto("channels")
    .values({ ...channelFixture, id: OTHER_CHANNEL_ID, number: "70" })
    .execute();
  await insertScheduleEntries(db, [
    {
      channelId: OTHER_CHANNEL_ID,
      mediaItemId: first,
      startsAt: T0 + 60 * MINUTE,
      endsAt: T0 + 75 * MINUTE,
      sequenceNumber: 3,
    },
    {
      channelId: OTHER_CHANNEL_ID,
      mediaItemId: first,
      startsAt: T0 + 110 * MINUTE,
      endsAt: T0 + 120 * MINUTE,
      sequenceNumber: 9,
    },
  ]);
  return { db, channelId };
}

// The entry IDs a query returned, so ordering tests read as sequences.
function ids(entries: readonly PlayoutEntry[]): string[] {
  return entries.map((entry) => entry.id);
}

/** Reads one of a channel's entries whole, wherever it airs. */
async function readEntry(
  db: Kysely<DatabaseSchema>,
  channelId: string,
  id: string,
) {
  const entries = await listPlayoutEntriesInWindow(
    db,
    channelId,
    T0,
    T0 + 1_000 * MINUTE,
  );
  return entries.find((entry) => entry.id === id);
}

describe("playout queries", () => {
  it("projects an entry with its media facts as stored", async () => {
    const { db, channelId } = await setup();

    const entry = await readEntry(db, channelId, "entry-0");

    expect(entry).toEqual({
      id: "entry-0",
      mediaItemId: "item-001",
      title: "Entry 0",
      startsAt: T0,
      endsAt: T0 + 22 * MINUTE,
      durationMs: 22 * MINUTE,
      breaks: [],
      createdAt: T0,
      updatedAt: T0,
      media: {
        path: "/media/movies/item-001.mkv",
        status: "available",
        durationMs: 22 * MINUTE,
        hasAudio: true,
        hasVideo: true,
        sourceFacts: SOURCE_FACTS,
        sourceHints: SOURCE_HINTS,
        loudnessLufs: null,
      },
    });
  });

  it("projects null source facts and hints for media with neither", async () => {
    const { db, channelId } = await setup();

    const entry = await readEntry(db, channelId, "entry-1");

    expect(entry?.media).toMatchObject({
      sourceFacts: null,
      sourceHints: null,
    });
  });

  it("projects an audio-only item's missing video stream", async () => {
    const { db, channelId } = await setup();

    const entry = await readEntry(db, channelId, "entry-2");

    expect(entry?.media).toMatchObject({ hasVideo: false });
  });

  it("finds when an entry starts, only on its own channel", async () => {
    const { db, channelId } = await setup();

    await expect(findEntryStartsAt(db, channelId, "entry-2")).resolves.toBe(
      T0 + 45 * MINUTE,
    );
    await expect(
      findEntryStartsAt(db, channelId, "entry-gone"),
    ).resolves.toBeUndefined();
    await expect(
      findEntryStartsAt(db, OTHER_CHANNEL_ID, "entry-2"),
    ).resolves.toBeUndefined();
  });

  it("never returns another channel's entries", async () => {
    const { db, channelId } = await setup();
    const otherEntryId = `${OTHER_CHANNEL_ID}-entry-3`;

    await expect(
      findEntryStartsAt(db, channelId, otherEntryId),
    ).resolves.toBeUndefined();
    await expect(
      listPlayoutEntriesAround(db, channelId, T0 + 103 * MINUTE, 5).then(ids),
    ).resolves.toEqual(["entry-7"]);
    await expect(
      listReservedTimeRanges(db, OTHER_CHANNEL_ID, T0),
    ).resolves.toEqual([]);
    await expect(
      listPlayoutEntriesInWindow(
        db,
        channelId,
        T0 + 69 * MINUTE,
        T0 + 80 * MINUTE,
      ),
    ).resolves.toEqual([]);
    await expect(
      listPlayoutEntriesAround(db, OTHER_CHANNEL_ID, T0 + 70 * MINUTE, 1).then(
        ids,
      ),
    ).resolves.toEqual([otherEntryId, `${OTHER_CHANNEL_ID}-entry-9`]);
  });

  it("lists the entry starting at or before an instant and up to count after it, however far", async () => {
    const { db, channelId } = await setup();

    // In the gap after entry-2: the one before it and the next one, 11 minutes on.
    await expect(
      listPlayoutEntriesAround(db, channelId, T0 + 70 * MINUTE, 1).then(ids),
    ).resolves.toEqual(["entry-2", "entry-7"]);
    // Exactly at a start, that entry is the one around the instant.
    await expect(
      listPlayoutEntriesAround(db, channelId, T0 + 22 * MINUTE, 1).then(ids),
    ).resolves.toEqual(["entry-1", "entry-2"]);
    await expect(
      listPlayoutEntriesAround(db, channelId, T0, 5).then(ids),
    ).resolves.toEqual(["entry-0", "entry-1", "entry-2", "entry-7"]);
    // Before the first entry there is none around, only those after.
    await expect(
      listPlayoutEntriesAround(db, channelId, T0 - 1, 2).then(ids),
    ).resolves.toEqual(["entry-0", "entry-1"]);
  });

  it("lists the ranges of a channel's reservations still to end, in start order", async () => {
    const { db, channelId } = await setup();
    const reservation = {
      channel_id: channelId,
      end_kind: "explicit" as const,
      source_kind: "media_items" as const,
      media_collection_id: null,
      playback_mode: null,
      created_at: T0,
      updated_at: T0,
    };
    await db
      .insertInto("reservations")
      .values([
        {
          ...reservation,
          id: "late",
          starts_at: T0 + 200 * MINUTE,
          ends_at: T0 + 230 * MINUTE,
        },
        {
          ...reservation,
          id: "ended",
          starts_at: T0 + 10 * MINUTE,
          ends_at: T0 + 20 * MINUTE,
        },
        {
          ...reservation,
          id: "early",
          starts_at: T0 + 70 * MINUTE,
          ends_at: T0 + 80 * MINUTE,
        },
      ])
      .execute();

    // A range ending exactly at the instant has ended.
    await expect(
      listReservedTimeRanges(db, channelId, T0 + 20 * MINUTE),
    ).resolves.toEqual([
      { startsAt: T0 + 70 * MINUTE, endsAt: T0 + 80 * MINUTE },
      { startsAt: T0 + 200 * MINUTE, endsAt: T0 + 230 * MINUTE },
    ]);
  });

  it("rejects a count that is not a positive integer before reading", async () => {
    const { db, channelId } = await setup();

    // SQLite treats a negative LIMIT as no limit, so a bad count would read
    // every later entry instead of failing.
    for (const count of [0, -1, 1.5, Number.NaN]) {
      await expect(
        listPlayoutEntriesAround(db, channelId, T0, count),
      ).rejects.toThrow(`following count must be a positive integer: ${count}`);
    }
  });

  it("lists entries overlapping a window in sequence order, edges exclusive", async () => {
    const { db, channelId } = await setup();

    await expect(
      listPlayoutEntriesInWindow(
        db,
        channelId,
        T0 + 22 * MINUTE,
        T0 + 81 * MINUTE,
      ).then(ids),
    ).resolves.toEqual(["entry-1", "entry-2", "entry-7"]);
    await expect(
      listPlayoutEntriesInWindow(
        db,
        channelId,
        T0 + 69 * MINUTE,
        T0 + 80 * MINUTE,
      ),
    ).resolves.toEqual([]);
  });

  describe("an entry with breaks", () => {
    // Entry 0 with a break ten minutes in and one after it. It ends two minutes
    // after its media does, inside entry 1, which no test here reads.
    async function setupBreaks() {
      const context = await setup();
      const { db } = context;
      await db
        .insertInto("media_items")
        .values([
          titledItemFixture("ad", { duration_ms: 60_000 }),
          titledItemFixture("bumper", { duration_ms: 5_000 }),
        ])
        .execute();
      await db
        .insertInto("schedule_entry_breaks")
        .values([
          {
            schedule_entry_id: "entry-0",
            position: 0,
            offset_ms: 10 * MINUTE,
          },
          { schedule_entry_id: "entry-0", position: 1, offset_ms: null },
        ])
        .execute();
      const clip = {
        schedule_entry_id: "entry-0",
        source_kind: "media_item" as const,
      };
      await db
        .insertInto("schedule_break_clips")
        .values([
          {
            ...clip,
            break_position: 0,
            position: 0,
            media_item_id: "bumper",
            kind: "bumper",
            duration_ms: 5_000,
          },
          {
            ...clip,
            break_position: 0,
            position: 1,
            media_item_id: "ad",
            kind: "commercial",
            duration_ms: 60_000,
          },
          {
            ...clip,
            break_position: 1,
            position: 0,
            media_item_id: "ad",
            kind: "commercial",
            duration_ms: 60_000,
          },
        ])
        .execute();
      return context;
    }

    it("projects its clips in airing order, each with its own media and loudness", async () => {
      const { db, channelId } = await setupBreaks();
      await db
        .updateTable("media_items")
        .set({ loudness_lufs: -14, loudness_measured_at: T0 })
        .where("id", "=", "ad")
        .execute();
      await db
        .updateTable("media_items")
        .set({ loudness_lufs: -27, loudness_measured_at: T0 })
        .where("id", "=", "item-001")
        .execute();

      const entry = await readEntry(db, channelId, "entry-0");

      const ad = {
        mediaItemId: "ad",
        kind: "commercial",
        durationMs: 60_000,
        media: { durationMs: 60_000, loudnessLufs: -14 },
      };
      expect(entry).toMatchObject({
        media: { loudnessLufs: -27 },
        breaks: [
          {
            offsetMs: 10 * MINUTE,
            clips: [
              { mediaItemId: "bumper", media: { loudnessLufs: null } },
              ad,
            ],
          },
          { offsetMs: null, clips: [ad] },
        ],
      });
      await expect(readEntry(db, channelId, "entry-1")).resolves.toMatchObject({
        breaks: [],
      });
    });

    it("leaves out the loudness of an earlier version of a file", async () => {
      const { db, channelId } = await setupBreaks();
      await db
        .updateTable("media_items")
        .set({
          probed_file_size: 900,
          probed_file_modified_at: 2_000,
          loudness_lufs: -14,
          loudness_measured_at: T0,
          loudness_file_size: 800,
          loudness_file_modified_at: 1_000,
        })
        .where("id", "=", "ad")
        .execute();

      const entry = await readEntry(db, channelId, "entry-0");

      expect(entry?.breaks[1]?.clips).toMatchObject([
        { media: { loudnessLufs: null } },
      ]);
    });

    it("keeps the place and length of a clip whose file a purge deleted", async () => {
      const { db, channelId } = await setupBreaks();
      await db
        .updateTable("schedule_break_clips")
        .set({ media_item_id: null })
        .where("media_item_id", "=", "bumper")
        .execute();

      const entry = await readEntry(db, channelId, "entry-0");

      expect(entry?.breaks[0]?.clips).toMatchObject([
        { mediaItemId: null, kind: "bumper", durationMs: 5_000, promo: null },
        { mediaItemId: "ad" },
      ]);
    });
  });
});
