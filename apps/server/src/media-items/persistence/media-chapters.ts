import type { ChapterMark } from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";

/**
 * Written with every probe that read the file's chapters, even when it found
 * none. Apart from `SOURCE_FACTS_VERSION`, because raising that one decodes the
 * whole library again.
 */
export const CHAPTERS_VERSION = 1;

/**
 * Reads one item's chapter marks in file order. An item whose chapters were
 * never read has none here; `haveChaptersBeenRead` tells the two apart.
 */
export async function findChapters(
  db: Kysely<DatabaseSchema>,
  mediaItemId: string,
): Promise<ChapterMark[]> {
  const byItem = await findChaptersByItem(db, [mediaItemId]);
  return byItem.get(mediaItemId) ?? [];
}

/**
 * Reads the chapter marks of any number of items in one statement, each item's
 * in file order. An item with none is left out.
 */
export async function findChaptersByItem(
  db: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<Map<string, ChapterMark[]>> {
  const rows = await db
    .selectFrom("media_chapters")
    .select(["media_item_id", "start_ms", "title"])
    .where("media_item_id", "in", jsonIdList(mediaItemIds))
    .orderBy("media_item_id")
    .orderBy("position")
    .execute();
  const byItem = new Map<string, ChapterMark[]>();
  for (const [id, own] of Map.groupBy(rows, (row) => row.media_item_id)) {
    byItem.set(
      id,
      own.map(({ start_ms, title }) => ({ startMs: start_ms, title })),
    );
  }
  return byItem;
}

/** Whether a scan has read one item's chapters, even if it found none. */
export async function haveChaptersBeenRead(
  db: Kysely<DatabaseSchema>,
  mediaItemId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("media_items")
    .select("id")
    .where("id", "=", mediaItemId)
    .where("chapters_version", "=", CHAPTERS_VERSION)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * Lists the items whose files can be read but whose chapters no scan has read,
 * so a break scan can read them before it decides whether to decode anything.
 */
export async function findItemsWithUnreadChapters(
  db: Kysely<DatabaseSchema>,
): Promise<string[]> {
  const rows = await db
    .selectFrom("media_items")
    .select("id")
    .where("status", "=", "available")
    .where("removed_at", "is", null)
    .where("chapters_version", "is distinct from", CHAPTERS_VERSION)
    .orderBy("id")
    .execute();
  return rows.map(({ id }) => id);
}
