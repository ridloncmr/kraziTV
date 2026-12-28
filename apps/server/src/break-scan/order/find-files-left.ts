import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import { needsCheck } from "../persistence/needs-check.js";
import { summarizeBreaks } from "../persistence/read-item-breaks.js";
import { findChannelShows } from "./find-channel-shows.js";
import { sortByAirtime } from "./sort-by-airtime.js";

/**
 * Works out which files kraziTV should check unasked, in the order to check
 * them: the channels' shows that have not been checked since they last changed
 * and do not use their chapter marks. Nothing on a disabled media root is
 * chosen. A file whose chapters were never read is listed, since only reading
 * them can tell.
 */
export async function findFilesLeft(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
): Promise<string[]> {
  const shows = await findChannelShows(db, channelIds, now);
  if (shows.length === 0) return [];
  const rows = await db
    .selectFrom("media_items as items")
    .innerJoin("media_roots as roots", "roots.id", "items.media_root_id")
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .select([
      "items.id",
      "items.probed_file_size",
      "items.probed_file_modified_at",
      "scans.state",
      "scans.probed_file_size as checked_file_size",
      "scans.probed_file_modified_at as checked_file_modified_at",
    ])
    .where("items.id", "in", jsonIdList(shows))
    .where("items.status", "=", "available")
    .where("items.removed_at", "is", null)
    .where("roots.enabled", "=", toSqliteBoolean(true))
    .execute();
  const unchecked = new Set(rows.filter(needsCheck).map(({ id }) => id));
  const breaks = await summarizeBreaks(db, [...unchecked]);
  const airtimes = await findNextAirtimes(db, channelIds, now);
  return sortByAirtime(
    shows
      .filter((id) => breaks.get(id)?.usesChapterMarks === false)
      .map((id) => ({
        mediaItemId: id,
        nextAirsAt: airtimes.get(id) ?? null,
      })),
  ).map(({ mediaItemId }) => mediaItemId);
}

/**
 * Reads when each item next starts on any of the channels. What airs now does
 * not count, since new break points never change it.
 */
async function findNextAirtimes(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom("schedule_entries")
    .select((eb) => ["media_item_id", eb.fn.min("starts_at").as("startsAt")])
    .where("channel_id", "in", jsonIdList(channelIds))
    .where("starts_at", ">", now)
    .groupBy("media_item_id")
    .execute();
  return new Map(rows.map((row) => [row.media_item_id, row.startsAt]));
}
