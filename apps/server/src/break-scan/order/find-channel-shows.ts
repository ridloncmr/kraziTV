import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import { readReservations } from "../../reservations/persistence/reservation-rows.js";

type ShowSource = { mediaCollectionId: string } | { mediaItemIds: string[] };

/**
 * Lists every media item the channels' assignments and unended reservations can
 * air, each once. Reads only IDs, and each collection once however many
 * channels play it: scheduling's own reads also work out every item's ordering
 * facts, which holds the event loop for seconds on a large library. Yields
 * between reads, in no transaction, since a change to programming starts the
 * whole list over anyway.
 */
export async function findChannelShows(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
): Promise<string[]> {
  const sources = await findAssignedSources(db, channelIds);
  for (const channelId of channelIds) {
    await yieldToEventLoop();
    const reservations = await readReservations(db, channelId, {
      endingAfter: now,
    });
    sources.push(...reservations.map(({ source }) => source));
  }

  const found = new Set<string>();
  const readCollections = new Set<string>();
  for (const source of sources) {
    if ("mediaItemIds" in source) {
      for (const id of source.mediaItemIds) found.add(id);
      continue;
    }
    if (readCollections.has(source.mediaCollectionId)) continue;
    readCollections.add(source.mediaCollectionId);
    await yieldToEventLoop();
    const members = await db
      .selectFrom("media_collection_items")
      .select("media_item_id")
      .where("media_collection_id", "=", source.mediaCollectionId)
      .orderBy("position")
      .execute();
    for (const { media_item_id } of members) found.add(media_item_id);
  }
  return [...found];
}

/** Reads what the channels' assignments play, each channel's in saved order. */
async function findAssignedSources(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
): Promise<ShowSource[]> {
  const rows = await db
    .selectFrom("programming_assignment_members as member")
    .innerJoin(
      "programming_source_assignments as assignment",
      "assignment.id",
      "member.assignment_id",
    )
    .select(["member.media_collection_id", "member.media_item_id"])
    .where("member.channel_id", "in", jsonIdList(channelIds))
    .orderBy("member.channel_id")
    .orderBy("assignment.assignment_order")
    .orderBy("assignment.id")
    .orderBy("member.position")
    .execute();
  return rows.flatMap((row): ShowSource[] => {
    if (row.media_collection_id !== null) {
      return [{ mediaCollectionId: row.media_collection_id }];
    }
    return row.media_item_id === null
      ? []
      : [{ mediaItemIds: [row.media_item_id] }];
  });
}
