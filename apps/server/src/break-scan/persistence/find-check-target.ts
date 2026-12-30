import { sql, type Kysely } from "kysely";

import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import { CHAPTERS_VERSION } from "../../media-items/persistence/media-chapters.js";
import type { BreakCheckTarget } from "../contracts.js";
import { selectNextAirtimes } from "../order/find-files-left.js";
import {
  CHECK_COLUMNS,
  MAX_TRIES,
  needsCheck,
  RETRY_DELAY_MS,
} from "./needs-check.js";
import { summarizeBreaks } from "./read-item-breaks.js";
import { endNeedlessRequests } from "./store-request.js";

/**
 * How many requests may be passed over in one go. Reading them all again for
 * each would take minutes for thousands, and more at once would hold the server.
 */
const PASSED_OVER_AT_ONCE = 100;

/**
 * The order requests take their turns in, for a query that names their table
 * `requests` and joins `selectNextAirtimes` as `airtimes`. Files to check at
 * once go before those only moved to the front, and those before the rest, asked
 * for many at a time. The first keep the order they were asked for in; of the
 * second the last one moved is in front, as the owner just put it there. The
 * rest go as files left do, what airs soonest on the channels first and what
 * never airs last, or asking for the whole library would put tonight's shows
 * days away.
 */
const REQUEST_TURN = sql`requests.goes_first desc,
  requests.runs_while_paused desc,
  case when requests.goes_first = 0
    then coalesce(airtimes.startsAt, ${sql.lit(Number.MAX_SAFE_INTEGER)}) end,
  case when requests.goes_first = 1 and requests.runs_while_paused = 0
    then -requests.requested_at else requests.requested_at end,
  requests.media_item_id`;

/**
 * Lists every item the owner asked to have checked, in the order of their
 * turns, whether or not one is waiting: `isRequestWaiting` tells.
 */
export async function findRequestedIds(
  db: Kysely<DatabaseSchema>,
  /** The channels whose shows are checked unasked. */
  channelIds: readonly string[],
  now: number,
): Promise<string[]> {
  const rows = await db
    .selectFrom("media_break_requests as requests")
    .leftJoin(
      selectNextAirtimes(db, channelIds, now).as("airtimes"),
      "airtimes.media_item_id",
      "requests.media_item_id",
    )
    .select("requests.media_item_id")
    .orderBy(REQUEST_TURN)
    .execute();
  return rows.map((row) => row.media_item_id);
}

/**
 * Reads the requested item to check next, passing over the ones given, those
 * on a media root that cannot be read, and those that failed, until their
 * retry is due or the file changes. One that failed every try is read only for
 * its request to be ended, unless that is for files asked for outright, which
 * starts with every try again. One that is no show any more is read to be ended
 * too, at its turn, since it may be a show again by then. One a scan marked
 * missing since it was asked for keeps waiting too, and is found once a scan sees
 * the file. While paused, only those the owner wants checked even then are read.
 *
 * They come in the order `REQUEST_TURN` says.
 *
 * Requests at the front that `endNeedlessRequests` ends make the answer
 * `passed_over`: the caller lets the server do other work and asks again, since
 * there may be thousands and something else may go first by then.
 *
 * This runs before every check, so it does nothing more when there is no
 * request, and otherwise starts from those rather than the whole catalog.
 */
export async function findNextRequested(
  db: Kysely<DatabaseSchema>,
  {
    channelIds,
    exceptIds,
    unreadableRootIds,
    isPaused,
    now,
  }: {
    /** The channels whose shows are checked unasked. */
    channelIds: readonly string[];
    exceptIds: readonly string[];
    unreadableRootIds: readonly string[];
    isPaused: boolean;
    now: number;
  },
): Promise<BreakCheckTarget | "passed_over" | undefined> {
  const requests = await db
    .selectFrom("media_break_requests")
    .select("media_item_id")
    .$if(isPaused, (query) =>
      query.where("runs_while_paused", "=", toSqliteBoolean(true)),
    )
    .execute();
  if (requests.length === 0) return undefined;
  // Not left to SQLite, which takes milliseconds to read in a list of thousands.
  const passedOver = new Set(exceptIds);
  const waitingIds = requests
    .map((request) => request.media_item_id)
    .filter((id) => !passedOver.has(id));
  if (waitingIds.length === 0) return undefined;
  const rows = await selectTargets(db)
    .innerJoin(
      "media_break_requests as requests",
      "requests.media_item_id",
      "items.id",
    )
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .leftJoin(
      selectNextAirtimes(db, channelIds, now).as("airtimes"),
      "airtimes.media_item_id",
      "items.id",
    )
    .select([
      "requests.runs_while_paused",
      "requests.includes_chapter_marks",
      ...CHECK_COLUMNS,
    ])
    .where("items.id", "in", jsonIdList(waitingIds))
    .where("items.media_root_id", "not in", jsonIdList(unreadableRootIds))
    .where((eb) =>
      eb.or([
        eb("scans.state", "is", null),
        eb("scans.state", "!=", "failed"),
        eb.and([
          eb("scans.tries", "<", MAX_TRIES),
          eb("scans.finished_at", "<=", now - RETRY_DELAY_MS),
        ]),
        eb.and([
          eb("scans.tries", ">=", MAX_TRIES),
          eb.or([
            eb("requests.includes_chapter_marks", "=", toSqliteBoolean(false)),
            eb("items.effective_clip_type", "!=", "show"),
          ]),
        ]),
        // Changed since, as `isCheckCurrent` tells.
        eb.and([
          eb("items.probed_file_size", "is not", null),
          eb("items.probed_file_modified_at", "is not", null),
          eb.or([
            eb(
              "scans.probed_file_size",
              "is not",
              eb.ref("items.probed_file_size"),
            ),
            eb(
              "scans.probed_file_modified_at",
              "is not",
              eb.ref("items.probed_file_modified_at"),
            ),
          ]),
        ]),
      ]),
    )
    .orderBy(REQUEST_TURN)
    // Without it every request's row is read out, and there may be thousands.
    .limit(PASSED_OVER_AT_ONCE)
    .execute();
  if (await endNeedlessRequests(db, rows)) return "passed_over";
  const [row] = rows;
  return (
    row &&
    toTarget(row, {
      includesChapterMarks: fromSqliteBoolean(row.includes_chapter_marks),
      runsWhilePaused: fromSqliteBoolean(row.runs_while_paused),
      isRequested: true,
      isLoudnessOnly: false,
    })
  );
}

/**
 * Reads one of the files `findFilesLeft` listed, or nothing when it no longer
 * needs a check: that list was made a while ago, and its chapter marks may
 * have been read or become breaks enough since, or it may be no show any more.
 */
export async function findLeft(
  db: Kysely<DatabaseSchema>,
  mediaItemId: string,
  now: number,
): Promise<BreakCheckTarget | undefined> {
  const row = await selectTargets(db)
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .select(CHECK_COLUMNS)
    .where("items.id", "=", mediaItemId)
    .where("roots.enabled", "=", toSqliteBoolean(true))
    .where("items.effective_clip_type", "=", "show")
    .executeTakeFirst();
  if (row === undefined || !needsCheck(row, now)) return undefined;
  return (await usesChapterMarks(db, mediaItemId))
    ? undefined
    : toTarget(row, {
        includesChapterMarks: false,
        runsWhilePaused: false,
        isRequested: false,
        isLoudnessOnly: false,
      });
}

/** Whether one item's own marks are breaks enough, by the rule every list uses. */
export async function usesChapterMarks(
  db: Kysely<DatabaseSchema>,
  mediaItemId: string,
): Promise<boolean> {
  const breaks = await summarizeBreaks(db, [mediaItemId]);
  return breaks.get(mediaItemId)?.usesChapterMarks ?? false;
}

/** Starts a read of what a check needs to know of each file that can be checked. */
export function selectTargets(db: Kysely<DatabaseSchema>) {
  return (
    db
      .selectFrom("media_items as items")
      .innerJoin("media_roots as roots", "roots.id", "items.media_root_id")
      .leftJoin("content_facts as content", "content.media_item_id", "items.id")
      .select([
        "items.id",
        "items.media_root_id",
        "roots.path as media_root_path",
        "items.path",
        "items.effective_clip_type",
        "items.duration_ms",
        "items.has_audio",
        "items.probed_file_size",
        "items.probed_file_modified_at",
        "items.chapters_version",
        "content.content_type",
      ])
      .where("items.status", "=", "available")
      // The plus keeps SQLite off this column's index, which leads through every
      // cataloged item, so that it starts from the few IDs a caller names.
      .where(sql`+items.removed_at`, "is", null)
      // The schema guarantees both facts for an available item.
      .$narrowType<{ duration_ms: number; has_audio: number }>()
  );
}

/** Describes one row of `selectTargets` as a check takes it. */
export function toTarget(
  row: Awaited<
    ReturnType<ReturnType<typeof selectTargets>["executeTakeFirstOrThrow"]>
  >,
  asked: Pick<
    BreakCheckTarget,
    | "includesChapterMarks"
    | "runsWhilePaused"
    | "isRequested"
    | "isLoudnessOnly"
  >,
): BreakCheckTarget {
  return {
    mediaItemId: row.id,
    mediaRootId: row.media_root_id,
    mediaRootPath: row.media_root_path,
    path: row.path,
    facts: {
      durationMs: row.duration_ms,
      hasAudio: fromSqliteBoolean(row.has_audio),
      isMovie: row.content_type === "movie",
    },
    fileSize: row.probed_file_size,
    fileModifiedAt: row.probed_file_modified_at,
    ...asked,
    hasUnreadChapters: row.chapters_version !== CHAPTERS_VERSION,
  };
}
