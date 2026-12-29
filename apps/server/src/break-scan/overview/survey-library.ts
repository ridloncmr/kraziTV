import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import { findFilesLeft } from "../order/find-files-left.js";
import {
  CHECK_COLUMNS,
  findRequestedIds,
} from "../persistence/find-check-target.js";
import { isGivenUp, needsCheck } from "../persistence/needs-check.js";
import {
  countTrusted,
  readItemBreaks,
} from "../persistence/read-item-breaks.js";
import type { FileReport, LibrarySurvey } from "./contracts.js";
import { findNextAirings } from "./find-next-airings.js";

/**
 * Reads every available file and what is left to check. One a scan did not find
 * is left out: it cannot be checked, and waits for a scan to see it again.
 * Yields between reads, because every channel on the air shares this thread and
 * a library holds thousands of files.
 */
export async function surveyLibrary(
  db: Kysely<DatabaseSchema>,
  channelIds: readonly string[],
  now: number,
): Promise<LibrarySurvey> {
  const files = new Map<string, FileReport>();
  for (const chunk of parameterChunks(await findAvailableIds(db))) {
    await yieldToEventLoop();
    for (const report of await reportFiles(db, chunk, now)) {
      files.set(report.mediaItemId, report);
    }
  }
  await yieldToEventLoop();
  const requestedIds = await findRequestedIds(db);
  // Those on a media root that cannot be read still wait.
  const leftIds = await findFilesLeft(db, channelIds, now, []);
  await yieldToEventLoop();
  const airings = await findNextAirings(db, channelIds, now);
  return {
    files,
    requestedIds,
    leftIds,
    airings,
    hasChannels: channelIds.length > 0,
  };
}

/** Reads some of the files of a survey again and puts them in their places. */
export async function updateSurvey(
  db: Kysely<DatabaseSchema>,
  { files }: LibrarySurvey,
  mediaItemIds: readonly string[],
  now: number,
): Promise<void> {
  for (const chunk of parameterChunks(mediaItemIds)) {
    await yieldToEventLoop();
    const reports = await reportFiles(db, chunk, now);
    const found = new Set(reports.map((report) => report.mediaItemId));
    for (const report of reports) files.set(report.mediaItemId, report);
    for (const id of chunk) if (!found.has(id)) files.delete(id);
  }
}

/** Lists the available files in the order Media Library does. */
async function findAvailableIds(db: Kysely<DatabaseSchema>): Promise<string[]> {
  const rows = await db
    .selectFrom("media_items as items")
    .innerJoin("media_roots as roots", "roots.id", "items.media_root_id")
    .select("items.id")
    .where("items.status", "=", "available")
    .where("items.removed_at", "is", null)
    .orderBy("roots.path_key")
    .orderBy("items.path_key")
    .orderBy("items.id")
    .execute();
  return rows.map(({ id }) => id);
}

/** Reads what is known of the available ones of some files. */
async function reportFiles(
  db: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  now: number,
): Promise<FileReport[]> {
  const rows = await db
    .selectFrom("media_items as items")
    .leftJoin("content_facts as content", "content.media_item_id", "items.id")
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .select([
      "items.id",
      "items.duration_ms",
      "items.probed_file_size",
      "items.probed_file_modified_at",
      "content.content_type",
      "scans.took_ms",
      "scans.failure_reason",
      ...CHECK_COLUMNS,
    ])
    .where("items.id", "in", jsonIdList(mediaItemIds))
    .where("items.status", "=", "available")
    // The schema guarantees a length for an available item.
    .$narrowType<{ duration_ms: number }>()
    .execute();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const breaks = await readItemBreaks(db, [...byId.keys()], now);
  return mediaItemIds.flatMap((id) => {
    const row = byId.get(id);
    const own = breaks.get(id);
    if (row === undefined || own === undefined) return [];
    // Without the break points, which a whole library's would fill memory with.
    const { breakPoints, state: _, ...stored } = own;
    return [
      {
        ...stored,
        mediaItemId: id,
        durationMs: row.duration_ms,
        isMovie: row.content_type === "movie",
        trustedCount: countTrusted(breakPoints),
        isDue: needsCheck(row, now),
        isGivenUp: isGivenUp(row),
        tookMs: row.took_ms,
      },
    ];
  });
}
