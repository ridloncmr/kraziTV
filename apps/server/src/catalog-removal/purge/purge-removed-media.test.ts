import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { type Kysely, sql } from "kysely";
import { afterEach, describe, expect, it } from "vitest";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import { FIXTURE_TIME, rootFixture } from "../../testing/catalog-fixtures.js";
import {
  channelFixture,
  programmingBlockFixture,
  scheduleStateFixture,
} from "../../testing/channel-fixtures.js";
import { EPISODE_REF } from "../../testing/metadata-match-fixtures.js";
import { countQueries } from "../../testing/query-counter.js";
import {
  insertScheduleEntries,
  seedScheduleScenario,
} from "../../testing/schedule-fixtures.js";
import {
  cleanUpTestEnvironment,
  openTestDatabase,
} from "../../testing/test-environment.js";
import { purgeRemovedMedia } from "./purge-removed-media.js";

afterEach(cleanUpTestEnvironment);

const MINUTE = 60_000;
const T0 = FIXTURE_TIME;
const NOW = T0 + 60 * MINUTE;
const OTHER_CHANNEL = "channel-other";

// Seeds four items on two channels' schedules:
// item-001 removed, every entry ended         -> purged with its entries
// item-002 removed, one entry still airing    -> waits, entries kept
// item-003 kept, its entries ended            -> untouched
// item-004 removed, never scheduled           -> purged
async function setup() {
  const { db } = await openTestDatabase();
  const { channelId } = await seedScheduleScenario(db, {
    items: [1, 2, 3, 4].map(() => ({ durationMs: 10 * MINUTE })),
    source: "chronological",
  });
  await db
    .insertInto("channels")
    .values({ ...channelFixture, id: OTHER_CHANNEL, number: "70" })
    .execute();
  await db
    .insertInto("channel_schedule_states")
    .values([
      { ...scheduleStateFixture, schedule_revision: 3 },
      {
        ...scheduleStateFixture,
        channel_id: OTHER_CHANNEL,
        schedule_revision: 7,
      },
    ])
    .execute();
  await insertScheduleEntries(db, [
    {
      mediaItemId: "item-001",
      startsAt: T0,
      endsAt: T0 + 10 * MINUTE,
      sequenceNumber: 0,
    },
    {
      mediaItemId: "item-002",
      startsAt: T0 + 10 * MINUTE,
      endsAt: T0 + 20 * MINUTE,
      sequenceNumber: 1,
    },
    {
      mediaItemId: "item-001",
      startsAt: T0 + 20 * MINUTE,
      endsAt: NOW,
      sequenceNumber: 2,
    },
    {
      mediaItemId: "item-003",
      startsAt: T0,
      endsAt: T0 + 10 * MINUTE,
      sequenceNumber: 0,
      channelId: OTHER_CHANNEL,
    },
    {
      mediaItemId: "item-002",
      startsAt: NOW - MINUTE,
      endsAt: NOW + MINUTE,
      sequenceNumber: 1,
      channelId: OTHER_CHANNEL,
    },
  ]);
  await db
    .deleteFrom("media_collection_items")
    .where("media_item_id", "in", ["item-001", "item-002", "item-004"])
    .execute();
  await db
    .updateTable("media_items")
    .set({ removed_at: T0 })
    .where("id", "in", ["item-001", "item-002", "item-004"])
    .execute();
  return { db, channelId };
}

// Reads each channel's revision, keyed by channel ID.
async function revisions(db: Kysely<DatabaseSchema>) {
  const rows = await db
    .selectFrom("channel_schedule_states")
    .select(["channel_id", "schedule_revision", "updated_at"])
    .orderBy("channel_id")
    .execute();
  return rows;
}

describe("purgeRemovedMedia", () => {
  it("deletes removed items no entry holds past now, with their ended entries", async () => {
    const { db, channelId } = await setup();

    await purgeRemovedMedia(db, () => NOW);

    await expect(
      db.selectFrom("media_items").select("id").orderBy("id").execute(),
    ).resolves.toEqual([{ id: "item-002" }, { id: "item-003" }]);
    await expect(
      db.selectFrom("schedule_entries").select("id").orderBy("id").execute(),
    ).resolves.toEqual([
      { id: "channel-other-entry-0" },
      { id: "channel-other-entry-1" },
      { id: "entry-1" },
    ]);
    // Only the channel that lost entries advances, once.
    await expect(revisions(db)).resolves.toEqual([
      { channel_id: channelId, schedule_revision: 4, updated_at: NOW },
      {
        channel_id: OTHER_CHANNEL,
        schedule_revision: 7,
        updated_at: scheduleStateFixture.updated_at,
      },
    ]);
  });

  it("remembers the latest airing of a movie each show lost, whichever file goes last", async () => {
    const { db, channelId } = await setup();
    await db
      .insertInto("metadata_provider_refs")
      .values(
        ["item-001", "item-002"].map((id) => ({
          ...EPISODE_REF,
          media_item_id: id,
        })),
      )
      .execute();
    const airings = () =>
      db
        .selectFrom("purged_airings")
        .select(["channel_id", "content_key", "sequence_number"])
        .orderBy("channel_id")
        .execute();
    const latest = {
      channel_id: channelId,
      content_key: JSON.stringify(["movie", EPISODE_REF.external_id]),
      sequence_number: 2,
    };

    // item-001 aired first and third on the channel, item-002 between.
    await purgeRemovedMedia(db, () => NOW);
    await expect(airings()).resolves.toEqual([latest]);

    await purgeRemovedMedia(db, () => NOW + MINUTE);
    await expect(airings()).resolves.toEqual([
      latest,
      { ...latest, channel_id: OTHER_CHANNEL, sequence_number: 1 },
    ]);
  });

  it("changes nothing when nothing is purgeable", async () => {
    const { db } = await setup();
    await purgeRemovedMedia(db, () => NOW);
    const before = await revisions(db);

    await purgeRemovedMedia(db, () => NOW);

    await expect(revisions(db)).resolves.toEqual(before);
  });
});

describe("purgeRemovedMedia with removed clips", () => {
  /** Puts one break of these clips after an entry of the `setup` schedule. */
  async function insertClips(
    db: Kysely<DatabaseSchema>,
    entryId: string,
    mediaItemIds: readonly string[],
  ) {
    await db
      .insertInto("schedule_entry_breaks")
      .values({ schedule_entry_id: entryId, position: 0, offset_ms: null })
      .execute();
    await db
      .insertInto("schedule_break_clips")
      .values(
        mediaItemIds.map((mediaItemId, position) => ({
          schedule_entry_id: entryId,
          break_position: 0,
          position,
          source_kind: "media_item" as const,
          media_item_id: mediaItemId,
          kind: "commercial" as const,
          duration_ms: 30_000 + position,
        })),
      )
      .execute();
  }

  /** Lists each clip as `<entry> <file> <length>`, in airing order. */
  async function readClips(db: Kysely<DatabaseSchema>) {
    const rows = await db
      .selectFrom("schedule_break_clips")
      .selectAll()
      .orderBy("schedule_entry_id")
      .orderBy("position")
      .execute();
    return rows.map(
      (row) =>
        `${row.schedule_entry_id} ${row.media_item_id} ${row.duration_ms}`,
    );
  }

  it("keeps one an unended entry airs until it ends, and clears it from ended ones", async () => {
    const { db } = await setup();
    // Airs a program of the kept item-003 until a minute after now.
    await db
      .updateTable("schedule_entries")
      .set({ media_item_id: "item-003" })
      .where("id", "=", "channel-other-entry-1")
      .execute();
    await insertClips(db, "channel-other-entry-0", ["item-004", "item-003"]);
    await insertClips(db, "channel-other-entry-1", ["item-004"]);
    // Goes with its entry, whose program is purged.
    await insertClips(db, "entry-0", ["item-003"]);
    const itemIds = async () =>
      (
        await db.selectFrom("media_items").select("id").orderBy("id").execute()
      ).map(({ id }) => id);

    await purgeRemovedMedia(db, () => NOW);

    await expect(itemIds()).resolves.toEqual(["item-003", "item-004"]);
    await expect(readClips(db)).resolves.toEqual([
      "channel-other-entry-0 null 30000",
      "channel-other-entry-0 item-003 30001",
      "channel-other-entry-1 item-004 30000",
    ]);

    await purgeRemovedMedia(db, () => NOW + MINUTE);

    await expect(itemIds()).resolves.toEqual(["item-003"]);
    await expect(readClips(db)).resolves.toEqual([
      "channel-other-entry-0 null 30000",
      "channel-other-entry-0 item-003 30001",
      "channel-other-entry-1 null 30000",
    ]);
  });

  it("clears a long history a part at a time", async () => {
    const { db } = await setup();
    await insertClips(
      db,
      "channel-other-entry-0",
      Array.from({ length: 4_500 }, () => "item-004"),
    );
    let parts = 0;
    const counted = countQueries(db, (node) => {
      if (JSON.stringify(node).includes("update schedule_break_clips")) {
        parts += 1;
      }
    });

    await purgeRemovedMedia(counted.db, () => NOW);

    expect(parts).toBe(2);
    expect(new Set(await readClips(db)).size).toBe(4_500);
    expect(
      (await readClips(db)).filter((clip) => clip.includes("item-004")),
    ).toEqual([]);
    await expect(
      db
        .selectFrom("media_items")
        .select("id")
        .where("id", "=", "item-004")
        .execute(),
    ).resolves.toEqual([]);
  });
});

describe("purgeRemovedMedia with a long history", () => {
  const LONG = 4_500;
  const SHORT = 100;

  // Seeds two removed items that aired 4,500 times on one channel and 100 times
  // on another, each channel's airings in one programming block.
  async function setupHistory() {
    const { db, channelId } = await setup();
    await db.deleteFrom("schedule_entries").execute();
    const channels = [
      { id: channelId, count: LONG },
      { id: OTHER_CHANNEL, count: SHORT },
    ];
    for (const { id, count } of channels) {
      await db
        .insertInto("programming_blocks")
        .values({
          ...programmingBlockFixture,
          id: `${id}-block`,
          channel_id: id,
        })
        .execute();
      const entries = Array.from({ length: count }, (_, index) => ({
        channelId: id,
        mediaItemId: index % 2 === 0 ? "item-001" : "item-004",
        startsAt: T0 + index,
        endsAt: T0 + index + 1,
        sequenceNumber: index,
      }));
      for (const chunk of parameterChunks(entries)) {
        await insertScheduleEntries(db, chunk);
      }
      await db
        .updateTable("schedule_entries")
        .set({ programming_block_id: `${id}-block` })
        .where("channel_id", "=", id)
        .execute();
    }
    return { db, channelId };
  }

  it("purges it a part at a time, and counts every program once", async () => {
    const { db, channelId } = await setupHistory();
    let turn = 0;
    const deletedAt: number[] = [];
    const counted = countQueries(db, (node) => {
      if (
        node.kind === "DeleteQueryNode" &&
        JSON.stringify(node.from).includes('"schedule_entries"')
      ) {
        deletedAt.push(turn);
        setImmediate(() => (turn += 1));
      }
    });

    await purgeRemovedMedia(counted.db, () => NOW);

    // 4,000 and 500 on the one channel, 100 on the other, each in its own turn.
    expect(deletedAt).toEqual([0, 1, 2]);
    await expect(
      db.selectFrom("schedule_entries").select("id").execute(),
    ).resolves.toEqual([]);
    await expect(
      db.selectFrom("media_items").select("id").orderBy("id").execute(),
    ).resolves.toEqual([{ id: "item-003" }]);
    await expect(
      db
        .selectFrom("programming_blocks")
        .select(["channel_id", "purged_programs", "purged_ms"])
        .orderBy("channel_id")
        .execute(),
    ).resolves.toEqual([
      { channel_id: channelId, purged_programs: LONG, purged_ms: LONG },
      { channel_id: OTHER_CHANNEL, purged_programs: SHORT, purged_ms: SHORT },
    ]);
    await expect(revisions(db)).resolves.toMatchObject([
      { channel_id: channelId, schedule_revision: 4 },
      { channel_id: OTHER_CHANNEL, schedule_revision: 8 },
    ]);
  });

  it("deletes breaks and clips a part at a time, each in a transaction of its own", async () => {
    const { db, channelId } = await setupHistory();
    // With 17 clips in a break, each of these entries has 18 rows.
    const withClips = db
      .selectFrom("schedule_entries")
      .select("id")
      .where("channel_id", "=", channelId)
      .where("sequence_number", "<", 500);
    await db
      .deleteFrom("schedule_entries")
      .where("id", "not in", withClips)
      .execute();
    const breaks = (await withClips.execute()).map(({ id }) => ({
      schedule_entry_id: id,
      position: 0,
      offset_ms: null,
    }));
    await db.insertInto("schedule_entry_breaks").values(breaks).execute();
    const clips = breaks.flatMap(({ schedule_entry_id }) =>
      Array.from({ length: 17 }, (_, position) => ({
        schedule_entry_id,
        break_position: 0,
        position,
        source_kind: "media_item" as const,
        media_item_id: "item-003",
        kind: "commercial" as const,
        duration_ms: 30_000,
      })),
    );
    for (const chunk of parameterChunks(clips)) {
      await db.insertInto("schedule_break_clips").values(chunk).execute();
    }
    const countRows = async () => {
      const { rows } = await sql<{ n: number }>`select
        (select count(*) from schedule_entries)
        + (select count(*) from schedule_entry_breaks)
        + (select count(*) from schedule_break_clips) as n`.execute(db);
      return rows[0]?.n ?? 0;
    };
    let purging = true;
    const purge = purgeRemovedMedia(db, () => NOW).finally(() => {
      purging = false;
    });
    // Each read waits for the transaction before it, so it sees every commit.
    const left = [await countRows()];
    while (purging) {
      left.push(await countRows());
      // Reads settle without the event loop, which the purge waits for.
      await yieldToEventLoop();
    }
    await purge;

    expect(left[0]).toBe(9_500);
    // 222 entries' breaks fit in a part. The entries themselves go last.
    const deleted = left
      .slice(1)
      .map((rows, index) => (left[index] ?? 0) - rows)
      .filter((rows) => rows > 0);
    expect(deleted).toEqual([3_996, 3_996, 1_008, 500]);
  });

  it("stops between two channels when told to, leaving the rest for the next purge", async () => {
    const { db } = await setupHistory();
    const stop = new AbortController();
    // The clock is read inside the first channel's transaction.
    const stopInFirst = () => {
      stop.abort();
      return NOW;
    };

    await purgeRemovedMedia(db, stopInFirst, stop.signal);

    const channelsLeft = db
      .selectFrom("schedule_entries")
      .select("channel_id")
      .distinct();
    await expect(channelsLeft.execute()).resolves.toEqual([
      { channel_id: OTHER_CHANNEL },
    ]);
    await purgeRemovedMedia(db, () => NOW);
    await expect(channelsLeft.execute()).resolves.toEqual([]);
  });

  it("lets other work use the database between two channels", async () => {
    const { db, channelId } = await setupHistory();
    let purging = true;
    const purge = purgeRemovedMedia(db, () => NOW).finally(() => {
      purging = false;
    });
    const seen = new Set<string>();
    while (purging) {
      const left = await db
        .selectFrom("schedule_entries")
        .select("channel_id")
        .distinct()
        .orderBy("channel_id")
        .execute();
      seen.add(left.map((row) => row.channel_id).join());
      // Reads settle without the event loop, which the purge waits for.
      await yieldToEventLoop();
    }
    await purge;

    // One channel is whole or gone, whatever the other is.
    expect([...seen]).toEqual([
      [channelId, OTHER_CHANNEL].join(),
      OTHER_CHANNEL,
      "",
    ]);
  });
});

describe("purgeRemovedMedia for removed roots", () => {
  it("deletes a removed root once it has no items, and keeps one that still has some", async () => {
    const { db } = await setup();
    await db
      .insertInto("media_roots")
      .values([
        {
          ...rootFixture,
          id: "root-empty",
          path: "/a",
          path_key: "/a",
          removed_at: T0,
        },
        { ...rootFixture, id: "root-cataloged", path: "/b", path_key: "/b" },
      ])
      .execute();
    // The fixture root holds item-002, which an airing entry keeps.
    await db
      .updateTable("media_roots")
      .set({ removed_at: T0 })
      .where("id", "=", rootFixture.id)
      .execute();

    await purgeRemovedMedia(db, () => NOW);

    await expect(
      db.selectFrom("media_roots").select("id").orderBy("id").execute(),
    ).resolves.toEqual([{ id: "root-cataloged" }, { id: rootFixture.id }]);
  });
});
