import type {
  BreakClip,
  ClipProgress,
  FilledBreak,
  GeneratedScheduleEntry,
} from "@krazitv/krazi-brain";
import type { Kysely } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../../database/writes/immediate-transaction.js";
import {
  FIXTURE_TIME,
  rootFixture,
  titledItemFixture,
} from "../../../testing/catalog-fixtures.js";
import { channelFixture } from "../../../testing/channel-fixtures.js";
import { sequentialIds } from "../../../testing/record-sources.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../../testing/test-environment.js";
import {
  insertEntryBreaks,
  readClipProgress,
  readEntryBreaks,
  readInfomercialProgress,
  restoreClipProgress,
} from "./entry-breaks.js";
import { insertEntries } from "../schedule-repository.js";

afterEach(cleanUpTestEnvironment);

const CHANNEL = channelFixture.id;
const SHOW_MS = 600_000;

type Shuffle = ClipProgress["shuffles"][string];

function shuffle(cycle: number, overrides: Partial<Shuffle> = {}): Shuffle {
  return {
    cycle,
    placeMediaItemId: "ad-1",
    lastMediaItemId: "ad-1",
    heldMediaItemIds: [],
    earlyMediaItemIds: [],
    ...overrides,
  };
}

function clip(
  mediaItemId: string,
  kind: BreakClip["kind"],
  durationMs: number,
): BreakClip {
  return { mediaItemId, kind, durationMs };
}

/** Builds the entry numbered `sequenceNumber`, each right after the last. */
function entry(
  sequenceNumber: number,
  clipProgress?: ClipProgress,
  breaks: readonly FilledBreak[] = [],
): GeneratedScheduleEntry {
  const startsAt = FIXTURE_TIME + sequenceNumber * 2 * SHOW_MS;
  return {
    mediaItemId: "show",
    title: "Show",
    startsAt,
    endsAt: startsAt + 2 * SHOW_MS,
    durationMs: SHOW_MS,
    sequenceNumber,
    programmingBlockId: null as unknown as string,
    mediaCollectionId: null,
    playbackMode: null,
    playbackIndex: null,
    ...(breaks.length === 0 ? {} : { breaks }),
    ...(clipProgress === undefined ? {} : { clipProgress }),
  };
}

/** Opens a database with the fixture channel, a show, and two ads. */
async function setup() {
  const { db } = await openTestDatabase();
  await db.insertInto("channels").values(channelFixture).execute();
  await db.insertInto("media_roots").values(rootFixture).execute();
  await db
    .insertInto("media_items")
    .values(["show", "ad-1", "ad-2"].map((id) => titledItemFixture(id)))
    .execute();
  const createId = sequentialIds("entry");
  /** Writes one chunk of entries as the schedule service does. */
  const write = (
    entries: readonly GeneratedScheduleEntry[],
    now = FIXTURE_TIME,
  ) =>
    runImmediateTransaction(db, async (trx) => {
      const ids = await insertEntries(trx, CHANNEL, entries, [], createId, now);
      await insertEntryBreaks(trx, CHANNEL, entries, ids, now);
      return ids;
    });
  return { db, write };
}

/** Lists which entry stored which shuffle, as `<sequence number> <key>`. */
async function progressRows(db: Kysely<DatabaseSchema>) {
  const rows = await db
    .selectFrom("channel_clip_progress")
    .select(["sequence_number", "cycle_key"])
    .orderBy("sequence_number")
    .orderBy("cycle_key")
    .execute();
  return rows.map((row) => `${row.sequence_number} ${row.cycle_key}`);
}

describe("entry breaks", () => {
  it("reads back an entry's three breaks as they were written", async () => {
    const { db, write } = await setup();
    const breaks: FilledBreak[] = [
      { offsetMs: 100_000, clips: [clip("ad-1", "bumper", 5_000)] },
      {
        offsetMs: 300_000,
        clips: [
          clip("ad-2", "commercial", 30_000),
          clip("ad-1", "promo", 15_000),
        ],
      },
      { offsetMs: null, clips: [clip("ad-2", "station_id", 10_000)] },
    ];

    const ids = await write([entry(0, undefined, breaks), entry(1)]);

    await expect(readEntryBreaks(db, ids)).resolves.toEqual(
      new Map([[ids[0], breaks]]),
    );
  });

  it("refuses a promo's held spot and leaves nothing of its chunk", async () => {
    const { db, write } = await setup();
    const held: FilledBreak = {
      offsetMs: null,
      clips: [
        clip("ad-1", "commercial", 30_000),
        { mediaItemId: null, kind: "promo", durationMs: 15_000, promo: null },
      ],
    };

    await expect(
      write([entry(0), entry(1, undefined, [held])]),
    ).rejects.toThrow("held spot");

    for (const table of [
      "schedule_entries",
      "schedule_entry_breaks",
      "schedule_break_clips",
    ] as const) {
      await expect(db.selectFrom(table).selectAll().execute()).resolves.toEqual(
        [],
      );
    }
  });
});

describe("clip progress", () => {
  it("starts every shuffle over on a channel that has aired no clip", async () => {
    const { db, write } = await setup();
    await write([entry(0)]);

    await expect(readClipProgress(db, CHANNEL)).resolves.toEqual({
      lastBreakMediaItemIds: [],
      shuffles: {},
    });
  });

  it("stores only the shuffles an entry moved, across chunks too, and reads all of them back", async () => {
    const { db, write } = await setup();
    const bumper = shuffle(0, {
      heldMediaItemIds: ["ad-2"],
      earlyMediaItemIds: ["ad-1"],
      timesHeldBack: { "ad-2": 3 },
    });
    const first = {
      lastBreakMediaItemIds: ["ad-1"],
      shuffles: { "bumper:out": bumper, commercial: shuffle(0) },
    };
    const second = {
      lastBreakMediaItemIds: ["ad-2"],
      shuffles: { ...first.shuffles, commercial: shuffle(1) },
    };
    const third = {
      lastBreakMediaItemIds: ["ad-1", "ad-2"],
      // A copy, as one read back from storage is.
      shuffles: { ...structuredClone(second.shuffles), promo: shuffle(0) },
    };

    await write([entry(0, first), entry(1, second), entry(2, second)]);
    await write([entry(3, third)]);

    await expect(progressRows(db)).resolves.toEqual([
      "0 bumper:out",
      "0 commercial",
      "1 commercial",
      "3 promo",
    ]);
    await expect(readClipProgress(db, CHANNEL)).resolves.toEqual(third);
  });

  it("reads what a regeneration from an instant would keep, deleting nothing", async () => {
    const { db, write } = await setup();
    const first = {
      lastBreakMediaItemIds: ["ad-1"],
      shuffles: { commercial: shuffle(0) },
    };
    const second = {
      lastBreakMediaItemIds: ["ad-2"],
      shuffles: { commercial: shuffle(1), promo: shuffle(0) },
    };
    await write([entry(0, first), entry(1, second)]);
    const { startsAt } = entry(1);

    await expect(readClipProgress(db, CHANNEL, startsAt)).resolves.toEqual(
      first,
    );
    await expect(readClipProgress(db, CHANNEL, startsAt + 1)).resolves.toEqual(
      second,
    );
    await expect(
      readClipProgress(db, CHANNEL, entry(0).startsAt),
    ).resolves.toEqual({ lastBreakMediaItemIds: [], shuffles: {} });
    await expect(readClipProgress(db, CHANNEL)).resolves.toEqual(second);
  });

  it("keeps the shuffles of a channel whose last break named nothing", async () => {
    const { db, write } = await setup();
    const shuffles = { commercial: shuffle(4) };
    await write([
      entry(0, { lastBreakMediaItemIds: ["ad-1"], shuffles }),
      entry(1, { lastBreakMediaItemIds: [], shuffles }),
    ]);

    await expect(readClipProgress(db, CHANNEL)).resolves.toEqual({
      lastBreakMediaItemIds: [],
      shuffles,
    });
  });

  it("continues a shuffle whose last entry a purge deleted", async () => {
    const { db, write } = await setup();
    const at = (cycle: number): ClipProgress => ({
      lastBreakMediaItemIds: [],
      shuffles: { commercial: shuffle(cycle) },
    });
    await write([entry(0, at(0)), entry(1, at(1)), entry(2, at(2))]);
    await db
      .deleteFrom("schedule_entries")
      .where("sequence_number", ">=", 1)
      .execute();

    await restoreClipProgress(db, CHANNEL, [{ sequenceNumber: 2 }]);

    await expect(readClipProgress(db, CHANNEL)).resolves.toEqual(at(1));
  });

  it("forgets a row only once an entry that has ended has a newer one", async () => {
    const { db, write } = await setup();
    const moved = (commercial: number, promo: number): ClipProgress => ({
      lastBreakMediaItemIds: [],
      shuffles: { commercial: shuffle(commercial), promo: shuffle(promo) },
    });
    await write([
      entry(0, moved(0, 0)),
      entry(1, moved(1, 0)),
      entry(2, moved(2, 1)),
      entry(3, moved(3, 1)),
    ]);
    // Only the first two have ended.
    const now = entry(2).startsAt;

    await write([entry(4, moved(4, 1))], now);

    await expect(progressRows(db)).resolves.toEqual([
      "0 promo",
      "1 commercial",
      "2 commercial",
      "2 promo",
      "3 commercial",
      "4 commercial",
    ]);
  });
});

describe("infomercial progress", () => {
  const aired = (sequenceNumber: number, clipProgress?: ClipProgress) => ({
    ...entry(sequenceNumber, clipProgress),
    infomercialProgress: {
      shuffle: shuffle(sequenceNumber, { heldMediaItemIds: ["ad-2"] }),
      lastStartedAt: entry(sequenceNumber).startsAt,
    },
  });

  it("is read from the last infomercial, however many shows follow, and never as a clip's", async () => {
    const { db, write } = await setup();
    await expect(readInfomercialProgress(db, CHANNEL)).resolves.toBeNull();
    const clips = {
      lastBreakMediaItemIds: ["ad-1"],
      shuffles: { commercial: shuffle(0) },
    };

    await write([aired(0), aired(1, clips), entry(2, clips), entry(3, clips)]);

    await expect(readInfomercialProgress(db, CHANNEL)).resolves.toEqual(
      aired(1).infomercialProgress,
    );
    await expect(readClipProgress(db, CHANNEL)).resolves.toEqual(clips);
  });

  it("goes back to the last infomercial a regeneration keeps, and is previewed there", async () => {
    const { db, write } = await setup();
    await write([aired(0), entry(1), aired(2), entry(3)]);

    await expect(
      readInfomercialProgress(db, CHANNEL, entry(2).startsAt),
    ).resolves.toEqual(aired(0).infomercialProgress);
    await restoreClipProgress(db, CHANNEL, [
      { sequenceNumber: 3 },
      { sequenceNumber: 2 },
    ]);
    await expect(readInfomercialProgress(db, CHANNEL)).resolves.toEqual(
      aired(0).infomercialProgress,
    );
  });

  it("keeps only the newest of the infomercials that have ended", async () => {
    const { db, write } = await setup();
    await write([aired(0), aired(1), aired(2)]);

    await write([aired(3)], entry(2).startsAt);

    await expect(progressRows(db)).resolves.toEqual([
      "1 infomercial",
      "2 infomercial",
      "3 infomercial",
    ]);
  });
});
