import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { Kysely } from "kysely";

import { fromSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import { findChannelShows } from "../order/find-channel-shows.js";
import { findRequestedIds } from "../persistence/find-check-target.js";
import {
  CHECK_COLUMNS,
  hasRetryComing,
  isGivenUp,
  needsCheck,
} from "../persistence/needs-check.js";
import {
  countTrusted,
  readItemBreaks,
} from "../persistence/read-item-breaks.js";
import type { FileReport, LibrarySurvey } from "./contracts.js";
import { findNextAirings } from "./find-next-airings.js";

/**
 * Reads every available file and what the owner asked for. One a scan did not find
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
  const requestedIds = await findRequestedIds(db, channelIds, now);
  const shows = await findChannelShows(db, channelIds, now);
  await yieldToEventLoop();
  const airings = await findNextAirings(db, channelIds, now);
  return {
    files,
    requestedIds,
    showIds: new Set(shows),
    airings,
    decidingChannelIds: new Set(channelIds),
    changesAt: requestedIds.reduce(
      (soonest, id) => Math.min(soonest, airings.get(id)?.startsAt ?? Infinity),
      Infinity,
    ),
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
    .innerJoin("media_roots as roots", "roots.id", "items.media_root_id")
    .leftJoin("content_facts as content", "content.media_item_id", "items.id")
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .leftJoin(
      "media_break_requests as requests",
      "requests.media_item_id",
      "items.id",
    )
    .select([
      "items.id",
      "items.media_root_id",
      "items.duration_ms",
      "items.probed_file_size",
      "items.probed_file_modified_at",
      "content.content_type",
      "scans.took_ms",
      "scans.failure_reason",
      "requests.includes_chapter_marks",
      "roots.enabled",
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
    const isEnabled = fromSqliteBoolean(row.enabled);
    // Without the break points, which a whole library's would fill memory with.
    const { breakPoints, state: _, ...stored } = own;
    return [
      {
        ...stored,
        mediaItemId: id,
        mediaRootId: row.media_root_id,
        durationMs: row.duration_ms,
        isMovie: row.content_type === "movie",
        trustedCount: countTrusted(breakPoints),
        isDue: isEnabled && needsCheck(row, now),
        isGivenUp: isGivenUp(row),
        // One nobody asked for gets none while its media root is disabled, and
        // it is over once its marks have become breaks enough.
        hasRetryComing:
          hasRetryComing(row) &&
          (isEnabled || row.includes_chapter_marks !== null) &&
          (!own.usesChapterMarks || row.includes_chapter_marks === 1),
        tookMs: row.took_ms,
      },
    ];
  });
}
