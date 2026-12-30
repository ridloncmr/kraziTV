import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { sql, type Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  effectiveContentIdentity,
  effectiveMetadata,
  METADATA_COLUMNS,
} from "../../media-items/persistence/effective-metadata.js";
import { selectWithMetadata } from "../../media-items/persistence/media-item-repository.js";
import type { MatchableItem, MediaCollectionMember } from "../contracts.js";

/** How many items one read takes; 20,000 in one held the event loop for 0.43 s. */
const ITEMS_PER_READ = 4_000;

// Reads page by it because it is the order SQLite stores items in, which
// costs no sort and is the order one read of everything returns.
const ROW_ID = sql<number>`media_items.rowid`;

/**
 * Reads every cataloged item's effective facts through the same join and
 * precedence rules as the Media Library, so a criterion never sees a fact
 * the owner does not. Removed items are left out, since removal takes an
 * item out of every collection; missing ones stay. Takes any executor, so
 * a pass reads the facts its own transaction writes against. The event loop
 * gets a turn after each full read, so streams keep writing while a large
 * library loads. A caller without a transaction may see a write that lands
 * between two reads, but never half of one item's facts.
 */
export async function readMatchableItems(
  executor: Kysely<DatabaseSchema>,
): Promise<MatchableItem[]> {
  const items: MatchableItem[] = [];
  let lastRowId = 0;
  for (;;) {
    const rows = await selectWithMetadata(executor)
      .select([
        "media_items.id",
        "media_items.title as item_title",
        "media_items.path",
        "media_items.status",
        "media_items.duration_ms",
        "media_items.effective_clip_type",
      ])
      .select(ROW_ID.as("row_id"))
      .select(METADATA_COLUMNS)
      .where("media_items.removed_at", "is", null)
      .where(ROW_ID, ">", lastRowId)
      .orderBy(ROW_ID)
      .limit(ITEMS_PER_READ)
      .execute();
    for (const row of rows) {
      items.push({
        id: row.id,
        title: row.item_title,
        path: row.path,
        status: row.status,
        durationMs: row.duration_ms,
        clipType: row.effective_clip_type,
        metadata: effectiveMetadata(row),
        identity: effectiveContentIdentity(row),
      });
      lastRowId = row.row_id;
    }
    if (rows.length < ITEMS_PER_READ) return items;
    await yieldToEventLoop();
  }
}

/**
 * Describes an item as the member it would be at a position, for collections
 * that are only proposed or previewed and have no saved members to read.
 */
export function toMember(
  item: MatchableItem,
  position: number,
): MediaCollectionMember {
  return {
    position,
    mediaItemId: item.id,
    title: item.title,
    path: item.path,
    status: item.status,
    durationMs: item.durationMs,
    clipType: item.clipType,
  };
}
