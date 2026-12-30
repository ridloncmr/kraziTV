import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { sql, type Kysely, type RawBuilder } from "kysely";

import { removeFromBuckets } from "../../channel-buckets/persistence/remove-from-buckets.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { replaceOwnClipTypes } from "../../clip-types/persistence/rewrite-clip-types.js";
import { compactPositions } from "../../database/writes/compact-positions.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import type { CatalogRemovalTarget } from "../contracts.js";
import { targetItemIds } from "../removal-target.js";

/** How many items are written between two turns of the event loop. */
const ITEMS_PER_TURN = 4_000;

/**
 * Marks the target removed at `now`, a root together with its items, drops
 * what the owner or a scan set on the items, such as their clip types,
 * collection exclusions, and breaks, so a scan that brings a file back starts
 * without them, and takes the items out of every collection and every bucket,
 * leaving the remaining members of each at contiguous zero-based positions in
 * their previous order. Items removed on
 * their own are remembered as deleted files, since a purge deletes their rows
 * and their root stays to be looked at; a removed root's would go with it.
 * Opens no transaction: removal is a schedule input change, so this runs inside
 * the change's transaction. The event loop gets a turn after each
 * `ITEMS_PER_TURN` items, so streams keep writing; beyond those turns the
 * statement count grows only with how many items had a clip type of their own
 * and how many buckets named an item.
 */
export async function removeFromCatalog(
  trx: Kysely<DatabaseSchema>,
  target: CatalogRemovalTarget,
  now: number,
): Promise<void> {
  const items = targetItemIds(target);
  const collections = await trx
    .selectFrom("media_collection_items")
    .select("media_collection_id")
    .distinct()
    .where("media_item_id", "in", items)
    .execute();
  const collectionIds = jsonIdList(
    collections.map((row) => row.media_collection_id),
  );

  if ("mediaRootId" in target) {
    await trx
      .updateTable("media_roots")
      .set({ removed_at: now })
      .where("id", "=", target.mediaRootId)
      .execute();
  } else {
    await trx
      .insertInto("deleted_media_files")
      .columns(["media_root_id", "path_key"])
      .expression(
        trx
          .selectFrom("media_items")
          .select(["media_root_id", "path_key"])
          .where("id", "in", items),
      )
      // An entry left from an earlier delete already says all this one would.
      .onConflict((conflict) => conflict.doNothing())
      .execute();
  }
  const itemIds = (
    await trx
      .selectFrom("media_items")
      .select("id")
      .where("id", "in", items)
      .execute()
  ).map((row) => row.id);
  for (const chunk of parameterChunks(itemIds, ITEMS_PER_TURN)) {
    await yieldToEventLoop();
    await clearRemovedItems(trx, jsonIdList(chunk), now);
  }
  await yieldToEventLoop();
  await removeFromBuckets(trx, { mediaItemIds: items }, now);
  await yieldToEventLoop();
  await trx
    .updateTable("media_collections")
    .set({ updated_at: now })
    .where("id", "in", collectionIds)
    .execute();
  await trx
    .deleteFrom("media_collection_items")
    .where("media_item_id", "in", items)
    .execute();
  await compactPositions(
    trx,
    "media_collection_items",
    ["media_collection_id"],
    sql<boolean>`media_collection_id in ${collectionIds}`,
  );
  await yieldToEventLoop();
}

/**
 * Marks the listed items removed at `now` and drops what a scan that finds
 * their files again would leave as it was. Waiting for the purge to delete it
 * would bring it back with the file. Bucket places are left to
 * `removeFromBuckets`, which finds the buckets to close up by them.
 */
async function clearRemovedItems(
  trx: Kysely<DatabaseSchema>,
  items: RawBuilder<string>,
  now: number,
): Promise<void> {
  await trx
    .updateTable("media_items")
    // Without its chapters an item is one whose chapters were never read.
    .set({
      removed_at: now,
      chapters_version: null,
      bumper_direction: null,
      loudness_lufs: null,
      loudness_measured_at: null,
      loudness_file_size: null,
      loudness_file_modified_at: null,
      loudness_tries: 0,
    })
    .where("id", "in", items)
    .where("removed_at", "is", null)
    .execute();
  for (const table of [
    "media_item_source_hints",
    "media_chapters",
    "media_break_scans",
    "media_break_candidates",
    "media_break_requests",
    "media_break_edits",
    "clip_type_suggestion_decisions",
    "media_collection_exclusions",
  ] as const) {
    await trx.deleteFrom(table).where("media_item_id", "in", items).execute();
  }
  const ownTyped = await trx
    .selectFrom("media_items")
    .select("id")
    .where("id", "in", items)
    .where("clip_type", "is not", null)
    .execute();
  if (ownTyped.length > 0) {
    await replaceOwnClipTypes(
      trx,
      ownTyped.map(({ id }) => id),
      null,
    );
  }
}
