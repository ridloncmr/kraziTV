import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely, RawBuilder } from "kysely";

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
 * Deletes every removed item that no schedule entry holds past `now`, with its
 * entries, all of which have ended, and then every removed root left without
 * items. Each channel's entries go in a transaction of their own, and the items
 * and roots in a last one, so a channel due to change programs waits for one
 * channel's history, never for them all. Stopping between two leaves every
 * channel whole and the items still removed, so the next purge goes on from
 * there, as it does after `stop`, which is looked at before each transaction.
 * Reads the clock in each transaction, once it holds write authority.
 */
export async function purgeRemovedMedia(
  db: Kysely<DatabaseSchema>,
  now: () => number,
  stop?: AbortSignal,
): Promise<void> {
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
  await yieldToEventLoop();
  if (stop?.aborted) return;
  await runImmediateTransaction(db, (trx) => purgeItemsAndRoots(trx, now()));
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

/**
 * Deletes the removed items no entry points at any more, and the removed roots
 * left without items. An item whose last program ended after its channel was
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
