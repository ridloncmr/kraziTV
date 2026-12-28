import type { ChapterMark } from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaChapterTable } from "../../database/schema/media-chapter-table.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";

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

/** Whether one item's chapters have been read, even if there were none. */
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
 * Stores the chapters of a file no scan had read them from, inside the caller's
 * write transaction. Changes nothing once a scan has, since the scan read the
 * file it cataloged, or once the item was removed.
 */
export async function saveUnreadChapters(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  chapters: readonly ChapterMark[],
): Promise<void> {
  const unread = await trx
    .updateTable("media_items")
    .set({ chapters_version: CHAPTERS_VERSION })
    .where("id", "=", mediaItemId)
    .where("removed_at", "is", null)
    .where("chapters_version", "is distinct from", CHAPTERS_VERSION)
    .returning("id")
    .executeTakeFirst();
  if (unread === undefined) return;
  // An older version's chapters may be there.
  await trx
    .deleteFrom("media_chapters")
    .where("media_item_id", "=", mediaItemId)
    .execute();
  for (const chunk of parameterChunks(toChapterRows(mediaItemId, chapters))) {
    await trx.insertInto("media_chapters").values(chunk).execute();
  }
}

/** One item's chapter marks as rows, whose positions keep the file's order. */
export function toChapterRows(
  mediaItemId: string,
  chapters: readonly ChapterMark[],
): MediaChapterTable[] {
  return chapters.map(({ startMs, title }, position) => ({
    media_item_id: mediaItemId,
    position,
    start_ms: startMs,
    title,
  }));
}
