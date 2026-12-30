import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { type Kysely, type RawBuilder, sql } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import { deleteEndedReservations } from "../../reservations/persistence/reservation-rows.js";
import { recordPurgedAirings } from "../../schedules/persistence/aired-content.js";
import { advanceScheduleRevision } from "../../schedules/persistence/schedule-repository.js";

/** How many rows are purged between two turns of the event loop. */
const ROWS_PER_TURN = 4_000;

/**
 * Deletes every removed item that no schedule entry holds past `now`, as its
 * program or as a clip in its breaks, with its entries, all of which have
 * ended, and then every removed root left without items. The breaks of those
 * entries go first, a part at a time, then each channel's entries in a
 * transaction of their own, clips a part at a time, and the items and roots in a
 * last one, so a channel due to change programs waits for one channel's history,
 * never for them all. Stopping between two leaves at most some ended entries
 * without their breaks, and the items still removed, so the next purge goes on from
 * there, as it does after `stop`, which is looked at before each transaction.
 * Reads the clock in each transaction, once it holds write authority.
 */
export async function purgeRemovedMedia(
  db: Kysely<DatabaseSchema>,
  now: () => number,
  stop?: AbortSignal,
): Promise<void> {
  await purgeBreaks(db, now, stop);
  const channels = await db
    .selectFrom("schedule_entries")
    .select("channel_id")
    .distinct()
    .where("media_item_id", "in", (eb) =>
      eb
        .selectFrom("media_items")
        .select("id")
        .where("removed_at", "is not", null),
    )
    .orderBy("channel_id")
    .execute();
  for (const { channel_id: channelId } of channels) {
    await yieldToEventLoop();
    if (stop?.aborted) return;
    await runImmediateTransaction(db, (trx) =>
      purgeChannelEntries(trx, channelId, now()),
    );
  }
  // Most purges have no clip to clear, and none of those takes write authority
  // for one.
  let mayHaveMore = await hasRemovedClip(db);
  while (mayHaveMore) {
    await yieldToEventLoop();
    if (stop?.aborted) return;
    const cleared = await runImmediateTransaction(db, (trx) =>
      clearEndedClips(trx, now()),
    );
    mayHaveMore = cleared === ROWS_PER_TURN;
  }
  await yieldToEventLoop();
  if (stop?.aborted) return;
  await runImmediateTransaction(db, (trx) => purgeItemsAndRoots(trx, now()));
}

/**
 * Deletes the breaks and clips of every ended entry of a removed item, each part
 * in a transaction of its own. An entry whose item still airs elsewhere is not
 * purged with them and stays without breaks: it has ended, so nothing airs it,
 * and playout reads it as one item. An entry can have dozens, and the commit of a
 * transaction that deleted them all would hold every stream up.
 */
async function purgeBreaks(
  db: Kysely<DatabaseSchema>,
  now: () => number,
  stop?: AbortSignal,
): Promise<void> {
  const entries = await db
    .selectFrom("schedule_entries")
    .select("id")
    .where("media_item_id", "in", (eb) =>
      eb
        .selectFrom("media_items")
        .select("id")
        .where("removed_at", "is not", null),
    )
    .where((eb) =>
      eb.exists(
        eb
          .selectFrom("schedule_entry_breaks")
          .select("position")
          .whereRef("schedule_entry_id", "=", "schedule_entries.id"),
      ),
    )
    .execute();
  const entryIds = entries.map(({ id }) => id);
  for (const chunk of parameterChunks(entryIds, ROWS_PER_TURN)) {
    await yieldToEventLoop();
    for (const turn of await splitIntoTurns(db, chunk)) {
      await yieldToEventLoop();
      if (stop?.aborted) return;
      await runImmediateTransaction(db, (trx) =>
        trx
          .deleteFrom("schedule_entry_breaks")
          .where("schedule_entry_id", "in", (eb) =>
            eb
              .selectFrom("schedule_entries")
              .select("id")
              .where("id", "in", jsonIdList(turn))
              .where("ends_at", "<=", now()),
          )
          .execute(),
      );
    }
  }
}

/**
 * Splits entries so that deleting the breaks and clips of one part deletes a
 * turn's worth of rows at most. An entry is never split, so one with more than
 * that is a part of its own.
 */
async function splitIntoTurns(
  db: Kysely<DatabaseSchema>,
  entryIds: readonly string[],
): Promise<string[][]> {
  const ids = jsonIdList(entryIds);
  const counts = await db
    .selectFrom("schedule_entry_breaks")
    .select((eb) => ["schedule_entry_id", eb.fn.countAll<number>().as("rows")])
    .where("schedule_entry_id", "in", ids)
    .groupBy("schedule_entry_id")
    .unionAll((eb) =>
      eb
        .selectFrom("schedule_break_clips")
        .select((clips) => [
          "schedule_entry_id",
          clips.fn.countAll<number>().as("rows"),
        ])
        .where("schedule_entry_id", "in", ids)
        .groupBy("schedule_entry_id"),
    )
    .execute();
  const rowsWith = new Map<string, number>();
  for (const { schedule_entry_id: id, rows } of counts) {
    rowsWith.set(id, (rowsWith.get(id) ?? 0) + rows);
  }

  const turns: string[][] = [];
  let left = 0;
  for (const id of entryIds) {
    const rows = rowsWith.get(id) ?? 0;
    if (turns.length === 0 || rows > left) {
      turns.push([]);
      left = ROWS_PER_TURN;
    }
    turns.at(-1)?.push(id);
    left -= rows;
  }
  return turns;
}

/**
 * Deletes one channel's entries of the items to purge, having counted them on
 * their programming blocks and remembered them by their content. A channel that
 * loses some advances its schedule revision once.
 */
async function purgeChannelEntries(
  trx: Kysely<DatabaseSchema>,
  channelId: string,
  now: number,
): Promise<void> {
  const entries = await trx
    .selectFrom("schedule_entries")
    .select(["schedule_entries.id", "media_item_id as mediaItemId"])
    .where("channel_id", "=", channelId)
    .where((eb) =>
      // One lookup an entry, where a list of every removed item would be built
      // again for each channel.
      eb.exists(
        eb
          .selectFrom("media_items")
          .select("media_items.id")
          .whereRef("media_items.id", "=", "schedule_entries.media_item_id")
          .where("removed_at", "is not", null),
      ),
    )
    .where("media_item_id", "not in", (eb) =>
      // By channel, since SQLite can then find unended entries without reading
      // the ended ones.
      eb
        .selectFrom("schedule_entries as held")
        .select("held.media_item_id")
        .where("held.channel_id", "in", (channels) =>
          channels.selectFrom("channels").select("channels.id"),
        )
        .where("held.ends_at", ">", now),
    )
    .execute();
  if (entries.length === 0) return;
  for (const chunk of parameterChunks(entries, ROWS_PER_TURN)) {
    await yieldToEventLoop();
    const entryIds = jsonIdList(chunk.map(({ id }) => id));
    await countOnBlocks(trx, entryIds);
    await recordPurgedAirings(trx, chunk);
    await trx
      .deleteFrom("schedule_entries")
      .where("id", "in", entryIds)
      .execute();
  }
  // Only ended entries went, so the planned programming a preview shows is
  // unchanged.
  await advanceScheduleRevision(trx, channelId, now, {
    programmingChanged: false,
  });
}

/**
 * Counts entries about to be deleted on the turns they aired in, which stay as
 * long as they were, so a later regeneration neither extends nor repeats one.
 */
async function countOnBlocks(
  trx: Kysely<DatabaseSchema>,
  entryIds: RawBuilder<string>,
): Promise<void> {
  await trx
    .updateTable("programming_blocks")
    .from(
      trx
        .selectFrom("schedule_entries")
        .select((eb) => [
          "programming_block_id",
          eb.fn.countAll<number>().as("programs"),
          eb.fn.sum<number>("duration_ms").as("aired_ms"),
        ])
        .where("id", "in", entryIds)
        .groupBy("programming_block_id")
        .as("purged"),
    )
    .set((eb) => ({
      purged_programs: eb("purged_programs", "+", eb.ref("purged.programs")),
      purged_ms: eb("purged_ms", "+", eb.ref("purged.aired_ms")),
    }))
    .whereRef("programming_blocks.id", "=", "purged.programming_block_id")
    .execute();
}

/** Whether any stored break, ended or not, airs a clip of a removed item. */
async function hasRemovedClip(db: Kysely<DatabaseSchema>): Promise<boolean> {
  const clip = await db
    .selectFrom("schedule_break_clips")
    .select("position")
    .where("media_item_id", "in", (eb) =>
      eb
        .selectFrom("media_items")
        .select("id")
        .where("removed_at", "is not", null),
    )
    .limit(1)
    .executeTakeFirst();
  return clip !== undefined;
}

/**
 * Clears the file of clips of removed items in entries that have ended, a turn's
 * worth at most, and returns how many. A clip keeps its place and length, which
 * the rest of its entry is timed by. Nothing planned changes, so no schedule
 * revision advances.
 */
async function clearEndedClips(
  trx: Kysely<DatabaseSchema>,
  now: number,
): Promise<number> {
  const { numAffectedRows } = await sql`
    update schedule_break_clips set media_item_id = null
    where rowid in (
      select clips.rowid
      from schedule_break_clips as clips
      join schedule_entries as entries on entries.id = clips.schedule_entry_id
      where clips.media_item_id in
          (select id from media_items where removed_at is not null)
        and entries.ends_at <= ${now}
      limit ${ROWS_PER_TURN})`.execute(trx);
  return Number(numAffectedRows ?? 0);
}

/**
 * Deletes the removed items no entry or clip points at any more, and the removed
 * roots left without items. An item whose last program ended after its channel was
 * purged still has entries, and waits for the next purge.
 */
async function purgeItemsAndRoots(
  trx: Kysely<DatabaseSchema>,
  now: number,
): Promise<void> {
  const items = await trx
    .selectFrom("media_items")
    .select("id")
    .where("removed_at", "is not", null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("schedule_entries")
            .select("schedule_entries.id")
            .whereRef("schedule_entries.media_item_id", "=", "media_items.id"),
        ),
      ),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("schedule_break_clips as clips")
            .select("clips.position")
            .whereRef("clips.media_item_id", "=", "media_items.id"),
        ),
      ),
    )
    .execute();
  const itemIds = items.map(({ id }) => id);
  // Only ended reservations can still list a removed item, since an
  // unended one refuses its removal; they go with it, after every entry has
  // been counted, since they may shorten one.
  await deleteEndedReservations(
    trx,
    { mediaItemIds: jsonIdList(itemIds) },
    now,
  );
  for (const chunk of parameterChunks(itemIds, ROWS_PER_TURN)) {
    await yieldToEventLoop();
    await trx
      .deleteFrom("media_items")
      .where("id", "in", jsonIdList(chunk))
      .execute();
  }
  await yieldToEventLoop();
  await trx
    .deleteFrom("media_roots")
    .where("removed_at", "is not", null)
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom("media_items")
            .select("media_items.id")
            .whereRef("media_items.media_root_id", "=", "media_roots.id"),
        ),
      ),
    )
    .execute();
}
