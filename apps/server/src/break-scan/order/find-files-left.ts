import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import type { FileLeft } from "../contracts.js";
import { CHECK_COLUMNS, needsCheck } from "../persistence/needs-check.js";
import { summarizeBreaks } from "../persistence/read-item-breaks.js";
import { findChannelShows } from "./find-channel-shows.js";
import { sortByAirtime } from "./sort-by-airtime.js";

/**
 * Works out which files kraziTV should check unasked, in the order to check
 * them: the channels' shows that have not been checked since they last changed,
 * or whose retry is due, and that do not use their chapter marks. A clip or an
 * infomercial a channel plays is not among them. Nothing on a disabled media
 * root is chosen, nor on one that cannot be read now. A file whose chapters were
 * never read is listed, since only reading them can tell.
 * Yields as it goes: SQLite answers on this thread, which every channel on the
 * air shares, and a library holds thousands of files. What changes meanwhile is
 * caught when a file's turn comes.
 */
export async function findFilesLeft(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
  unreadableRootIds: readonly string[],
): Promise<FileLeft[]> {
  const shows = await findChannelShows(db, channelIds, now);
  const left: string[] = [];
  for (const chunk of parameterChunks(shows)) {
    await yieldToEventLoop();
    left.push(...(await findUnchecked(db, chunk, now, unreadableRootIds)));
  }
  if (left.length === 0) return [];
  await yieldToEventLoop();
  const airtimes = await findNextAirtimes(db, channelIds, now);
  return sortByAirtime(
    left.map((id) => ({
      mediaItemId: id,
      nextAirsAt: airtimes.get(id) ?? null,
    })),
  );
}

/** Keeps the files that need a check, in the order given. */
async function findUnchecked(
  db: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  now: number,
  unreadableRootIds: readonly string[],
): Promise<string[]> {
  const rows = await db
    .selectFrom("media_items as items")
    .innerJoin("media_roots as roots", "roots.id", "items.media_root_id")
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .select([
      "items.id",
      "items.probed_file_size",
      "items.probed_file_modified_at",
      ...CHECK_COLUMNS,
    ])
    .where("items.id", "in", jsonIdList(mediaItemIds))
    .where("items.media_root_id", "not in", jsonIdList(unreadableRootIds))
    .where("items.status", "=", "available")
    .where("items.effective_clip_type", "=", "show")
    .where("items.removed_at", "is", null)
    .where("roots.enabled", "=", toSqliteBoolean(true))
    .execute();
  const unchecked = rows
    .filter((row) => needsCheck(row, now))
    .map(({ id }) => id);
  const breaks = await summarizeBreaks(db, unchecked);
  return mediaItemIds.filter(
    (id) => breaks.get(id)?.usesChapterMarks === false,
  );
}

/** Reads when each item next starts, as `selectNextAirtimes` says. */
async function findNextAirtimes(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
): Promise<Map<string, number>> {
  const rows = await selectNextAirtimes(db, channelIds, now).execute();
  return new Map(rows.map((row) => [row.media_item_id, row.startsAt]));
}

/**
 * Selects when each item next starts on any of the channels. What airs now does
 * not count, since new break points never change it.
 */
export function selectNextAirtimes(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
) {
  return db
    .selectFrom("schedule_entries")
    .select((eb) => ["media_item_id", eb.fn.min("starts_at").as("startsAt")])
    .where("channel_id", "in", jsonIdList(channelIds))
    .where("starts_at", ">", now)
    .groupBy("media_item_id");
}
