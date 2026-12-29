import type { Kysely } from "kysely";

import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import type { BreakCheckRequest, CheckNextRequest } from "../contracts.js";
import { isRequestWaiting, needsCheck, type CheckRow } from "./needs-check.js";
import { summarizeBreaks } from "./read-item-breaks.js";

/**
 * Stores that one item is to be checked ahead of the rest, even while paused,
 * even if its own marks are enough, with all its tries again, inside the
 * caller's transaction. An item already asked for this way keeps its place among
 * those; one only moved to the front before takes its place as of now. One that failed reads as unchecked from
 * here on, not only once its check starts: a failed one waits an hour whatever
 * its tries say.
 */
export async function storeRequest(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  now: number,
): Promise<BreakCheckRequest> {
  const item = await findItem(trx, mediaItemId);
  if (item === undefined) return "not_found";
  if (item.status !== "available") return "unavailable";
  const asked = {
    goes_first: toSqliteBoolean(true),
    runs_while_paused: toSqliteBoolean(true),
    includes_chapter_marks: toSqliteBoolean(true),
  };
  await trx
    .insertInto("media_break_requests")
    .values({ media_item_id: mediaItemId, ...asked, requested_at: now })
    .onConflict((conflict) =>
      conflict.column("media_item_id").doUpdateSet((eb) => ({
        ...asked,
        requested_at: eb
          .case()
          .when("media_break_requests.runs_while_paused", "=", 0)
          .then(now)
          .else(eb.ref("media_break_requests.requested_at"))
          .end(),
      })),
    )
    .execute();
  await trx
    .updateTable("media_break_scans")
    .set({ tries: 0 })
    .where("media_item_id", "=", mediaItemId)
    .execute();
  await trx
    .updateTable("media_break_scans")
    .set({ state: "unchecked", failure_reason: null })
    .where("media_item_id", "=", mediaItemId)
    .where("state", "=", "failed")
    .execute();
  return "requested";
}

/**
 * Stores that an item waiting for a check goes before the others waiting,
 * inside the caller's transaction. It only moves the item: its tries, the hour
 * a failed one waits, a pause, and whether its own marks are enough all stand.
 * An item that is not waiting is refused, or a click on a row that is out of
 * date would have a file checked that nobody asked for.
 */
export async function storeCheckNext(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  {
    isChannelShow,
    usesChapterMarks,
  }: {
    /** Whether a channel with commercials plays it, so it is checked unasked. */
    isChannelShow: boolean;
    usesChapterMarks: boolean;
  },
  now: number,
): Promise<CheckNextRequest> {
  const item = await findItem(trx, mediaItemId);
  if (item === undefined) return "not_found";
  if (item.status !== "available") return "unavailable";
  const { includes_chapter_marks } = item;
  const isWaiting =
    includes_chapter_marks === null
      ? isChannelShow &&
        fromSqliteBoolean(item.enabled) &&
        !usesChapterMarks &&
        // A failed file still has its retry coming, however long that is off.
        needsCheck(item, Infinity)
      : isRequestWaiting(
          { ...item, includes_chapter_marks },
          usesChapterMarks,
          Infinity,
        );
  if (!isWaiting) return "not_waiting";
  const moved = { goes_first: toSqliteBoolean(true), requested_at: now };
  await trx
    .insertInto("media_break_requests")
    .values({
      media_item_id: mediaItemId,
      ...moved,
      runs_while_paused: toSqliteBoolean(false),
      includes_chapter_marks: toSqliteBoolean(false),
    })
    .onConflict((conflict) =>
      conflict
        .column("media_item_id")
        .doUpdateSet(moved)
        // Already before everything this could move it ahead of.
        .where("media_break_requests.runs_while_paused", "=", 0),
    )
    .execute();
  return "requested";
}

/**
 * Ends the requests given, which come in the order of their turns, up to the
 * first whose file is still waiting, and answers whether there were any. Nothing
 * else changes for their files: their own marks are enough, or they are back at
 * a version that failed every try, and the owner did not ask for such a file
 * outright. One asked for outright since it was read stays.
 */
export async function endNeedlessRequests(
  db: Kysely<DatabaseSchema>,
  requests: readonly (CheckRow & {
    id: string;
    includes_chapter_marks: number;
  })[],
  now: number,
): Promise<boolean> {
  const breaks = await summarizeBreaks(
    db,
    requests
      .filter((row) => row.includes_chapter_marks === 0)
      .map(({ id }) => id),
  );
  const firstWaiting = requests.findIndex((row) =>
    isRequestWaiting(row, breaks.get(row.id)?.usesChapterMarks ?? false, now),
  );
  const needless =
    firstWaiting < 0 ? requests : requests.slice(0, firstWaiting);
  if (needless.length === 0) return false;
  await db
    .deleteFrom("media_break_requests")
    .where("media_item_id", "in", jsonIdList(needless.map(({ id }) => id)))
    .where("includes_chapter_marks", "=", toSqliteBoolean(false))
    .execute();
  return true;
}

/** Reads what decides whether a request for one cataloged item is accepted. */
function findItem(trx: Kysely<DatabaseSchema>, mediaItemId: string) {
  return trx
    .selectFrom("media_items as items")
    .innerJoin("media_roots as roots", "roots.id", "items.media_root_id")
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .leftJoin(
      "media_break_requests as requests",
      "requests.media_item_id",
      "items.id",
    )
    .select([
      "items.status",
      "items.probed_file_size",
      "items.probed_file_modified_at",
      "scans.state",
      "scans.tries",
      "scans.finished_at",
      "scans.probed_file_size as checked_file_size",
      "scans.probed_file_modified_at as checked_file_modified_at",
      "requests.includes_chapter_marks",
      "roots.enabled",
    ])
    .where("items.id", "=", mediaItemId)
    .where("items.removed_at", "is", null)
    .executeTakeFirst();
}
