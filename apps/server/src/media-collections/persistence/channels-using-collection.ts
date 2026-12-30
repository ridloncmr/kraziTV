import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";

type Executor = Kysely<DatabaseSchema>;

/**
 * Lists the channels whose programming plays any of the collections, through
 * an assignment or a reservation that has not ended by `now`, in ID order.
 * These are the ones that refuse a collection's delete. A bucket never does,
 * so whoever changes what a collection holds asks
 * `findChannelsUsingCollections` instead.
 */
export async function findChannelsPlayingCollections(
  executor: Executor,
  mediaCollectionIds: readonly string[],
  now: number,
): Promise<string[]> {
  const rows = await selectPlaying(executor, mediaCollectionIds, now)
    .orderBy("channel_id")
    .execute();
  return rows.map(({ channel_id }) => channel_id);
}

/**
 * Lists the channels that take anything from any of the collections, by
 * playing it or by holding it in a bucket, in ID order, so a change to what a
 * collection holds regenerates each.
 */
export async function findChannelsUsingCollections(
  executor: Executor,
  mediaCollectionIds: readonly string[],
  now: number,
): Promise<string[]> {
  const rows = await selectPlaying(executor, mediaCollectionIds, now)
    .union(
      executor
        .selectFrom("channel_bucket_members")
        .select("channel_id")
        .where("media_collection_id", "in", jsonIdList(mediaCollectionIds)),
    )
    .orderBy("channel_id")
    .execute();
  return rows.map(({ channel_id }) => channel_id);
}

// Starts a read of the channels whose assignments or unended reservations
// name any of the collections, each channel once.
function selectPlaying(
  executor: Executor,
  mediaCollectionIds: readonly string[],
  now: number,
) {
  const ids = jsonIdList(mediaCollectionIds);
  return executor
    .selectFrom("programming_assignment_members")
    .select("channel_id")
    .where("media_collection_id", "in", ids)
    .union(
      executor
        .selectFrom("reservations")
        .select("channel_id")
        .where("media_collection_id", "in", ids)
        .where("ends_at", ">", now),
    );
}
