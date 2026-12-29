import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { sql, type Kysely, type RawBuilder } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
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
 * Deletes every removed item that no schedule entry holds past `now`,
 * together with its entries, all of which have ended, are counted on their
 * programming blocks, and are remembered by their content, and then every
 * removed root left without items. Each channel that loses entries advances its schedule revision once, in the
 * caller's transaction, which must hold write authority; a channel in
 * `alreadyAdvanced` was advanced earlier in the same commit and is left alone,
 * since a commit advances a revision only once.
 * The event loop gets a turn after each `ROWS_PER_TURN` items and entries, so
 * streams keep writing; statements grow with those turns and the channels that
 * lose entries, never item by item.
 */
export async function purgeRemovedMedia(
  trx: Kysely<DatabaseSchema>,
  now: number,
  alreadyAdvanced: ReadonlySet<string> = new Set(),
): Promise<void> {
  await yieldToEventLoop();
  const purgeable = await findPurgeableItems(trx, now);
  const channelIds = new Set<string>();
  for (const itemIds of chunkByEntries(purgeable)) {
    await yieldToEventLoop();
    for (const id of await purgeEntries(trx, jsonIdList(itemIds))) {
      channelIds.add(id);
    }
  }
  await yieldToEventLoop();
  const purgeableIds = purgeable.map(({ id }) => id);
  // Only ended reservations can still list a removed item, since an
  // unended one refuses its removal; they go with it, after every entry has
  // been counted, since they may shorten one.
  await deleteEndedReservations(
    trx,
    { mediaItemIds: jsonIdList(purgeableIds) },
    now,
  );
  for (const itemIds of parameterChunks(purgeableIds, ROWS_PER_TURN)) {
    await trx
      .deleteFrom("media_items")
      .where("id", "in", jsonIdList(itemIds))
      .execute();
    await yieldToEventLoop();
  }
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

  for (const channelId of channelIds) {
    if (alreadyAdvanced.has(channelId)) continue;
    // Only ended entries went, so the planned programming a preview shows
    // is unchanged.
    await advanceScheduleRevision(trx, channelId, now, {
      programmingChanged: false,
    });
  }
}

/** A removed item with nothing left to air, and how many entries it aired in. */
interface PurgeableItem {
  id: string;
  entryCount: number;
}

/**
 * Lists every removed item no entry holds past `now`. Asks which items the
 * channels still hold, not when each removed item aired, since SQLite can find
 * a channel's unended entries without reading its history.
 */
async function findPurgeableItems(
  trx: Kysely<DatabaseSchema>,
  now: number,
): Promise<PurgeableItem[]> {
  return trx
    .selectFrom("media_items")
    .select([
      "media_items.id",
      sql<number>`(
        select count(*) from schedule_entries
        where schedule_entries.media_item_id = media_items.id
      )`.as("entryCount"),
    ])
    .where("removed_at", "is not", null)
    .where("media_items.id", "not in", (eb) =>
      eb
        .selectFrom("schedule_entries")
        .select("media_item_id")
        .where("channel_id", "in", (channels) =>
          channels.selectFrom("channels").select("channels.id"),
        )
        .where("ends_at", ">", now),
    )
    .execute();
}

// Splits items so that no chunk holds more than one turn's rows, counting an
// item and each of its entries as one, except where a single item does alone.
function chunkByEntries(items: readonly PurgeableItem[]): string[][] {
  const chunks: string[][] = [];
  let chunk: string[] = [];
  let rows = 0;
  for (const { id, entryCount } of items) {
    if (chunk.length > 0 && rows + 1 + entryCount > ROWS_PER_TURN) {
      chunks.push(chunk);
      chunk = [];
      rows = 0;
    }
    chunk.push(id);
    rows += 1 + entryCount;
  }
  return chunk.length > 0 ? [...chunks, chunk] : chunks;
}

/**
 * Deletes the entries of the listed items, having counted them on their
 * programming blocks and remembered them by their content. Returns the
 * channels that lost some.
 */
async function purgeEntries(
  trx: Kysely<DatabaseSchema>,
  items: RawBuilder<string>,
): Promise<string[]> {
  const channels = await trx
    .selectFrom("schedule_entries")
    .select("channel_id")
    .distinct()
    .where("media_item_id", "in", items)
    .execute();
  // The turns they aired in stay as long as they were, so a later
  // regeneration neither extends nor repeats one.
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
        .where("media_item_id", "in", items)
        .groupBy("programming_block_id")
        .as("purged"),
    )
    .set((eb) => ({
      purged_programs: eb("purged_programs", "+", eb.ref("purged.programs")),
      purged_ms: eb("purged_ms", "+", eb.ref("purged.aired_ms")),
    }))
    .whereRef("programming_blocks.id", "=", "purged.programming_block_id")
    .execute();
  await recordPurgedAirings(trx, items);
  await trx
    .deleteFrom("schedule_entries")
    .where("media_item_id", "in", items)
    .execute();
  return channels.map((row) => row.channel_id);
}
