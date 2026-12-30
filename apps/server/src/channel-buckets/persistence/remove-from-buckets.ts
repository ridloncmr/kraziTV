import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { sql, type Kysely, type RawBuilder } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { compactPositions } from "../../database/writes/compact-positions.js";
import { recordConfigurationChange } from "../../schedules/persistence/assignment-sources.js";

/** The bucket members to take out: those naming a collection, or any of the items a subquery selects. */
type RemovedSource =
  { mediaCollectionId: string } | { mediaItemIds: RawBuilder<string> };

/**
 * Takes what is leaving the catalog out of every bucket that names it, before
 * its row goes, and closes the gaps, so each bucket's remaining members keep
 * their order at contiguous zero-based positions. Returns the channels that
 * lost a member, each of whose configuration revision advances once, for the
 * caller to regenerate in the same transaction. A bucket can hold thousands of
 * files, so the event loop gets a turn before each one.
 */
export async function removeFromBuckets(
  trx: Kysely<DatabaseSchema>,
  source: RemovedSource,
  now: number,
): Promise<string[]> {
  const leaving =
    "mediaCollectionId" in source
      ? sql<boolean>`media_collection_id = ${source.mediaCollectionId}`
      : sql<boolean>`media_item_id in ${source.mediaItemIds}`;
  const buckets = await trx
    .selectFrom("channel_bucket_members")
    .select(["channel_id", "bucket"])
    .distinct()
    .where(leaving)
    .orderBy("channel_id")
    .execute();
  for (const { channel_id: channelId, bucket } of buckets) {
    await yieldToEventLoop();
    const inBucket = sql<boolean>`channel_id = ${channelId} and bucket = ${bucket}`;
    await trx
      .deleteFrom("channel_bucket_members")
      .where(inBucket)
      .where(leaving)
      .execute();
    await compactPositions(
      trx,
      "channel_bucket_members",
      ["channel_id", "bucket"],
      inBucket,
    );
  }
  const channelIds = [...new Set(buckets.map((row) => row.channel_id))];
  for (const channelId of channelIds) {
    await recordConfigurationChange(trx, channelId, now);
  }
  return channelIds;
}
