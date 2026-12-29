import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { BreakCheckRequest, CheckNextRequest } from "../contracts.js";
import { needsCheck } from "./needs-check.js";

/**
 * Stores that one item is to be checked ahead of the rest, even while paused,
 * with all its tries again, inside the caller's transaction. An item already
 * waiting keeps its place among those. One that failed reads as unchecked from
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
  const urgency = {
    goes_first: toSqliteBoolean(true),
    runs_while_paused: toSqliteBoolean(true),
  };
  await trx
    .insertInto("media_break_requests")
    .values({ media_item_id: mediaItemId, ...urgency, requested_at: now })
    .onConflict((conflict) =>
      conflict.column("media_item_id").doUpdateSet(urgency),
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
 * a failed one waits, and a pause all stand. An item with no check due is
 * refused, or a click on a row that is out of date would have a finished file
 * checked again.
 */
export async function storeCheckNext(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  usesChapterMarks: boolean,
  now: number,
): Promise<CheckNextRequest> {
  const item = await findItem(trx, mediaItemId);
  if (item === undefined) return "not_found";
  if (item.status !== "available") return "unavailable";
  if (item.requested_at === null) {
    // A failed file still has its retry coming, however long that is off.
    const isWaiting = !usesChapterMarks && needsCheck(item, Infinity);
    if (!isWaiting) return "not_waiting";
  }
  const moved = { goes_first: toSqliteBoolean(true), requested_at: now };
  await trx
    .insertInto("media_break_requests")
    .values({
      media_item_id: mediaItemId,
      ...moved,
      runs_while_paused: toSqliteBoolean(false),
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

/** Reads what decides whether a request for one cataloged item is accepted. */
function findItem(trx: Kysely<DatabaseSchema>, mediaItemId: string) {
  return trx
    .selectFrom("media_items as items")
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
      "requests.requested_at",
    ])
    .where("items.id", "=", mediaItemId)
    .where("items.removed_at", "is", null)
    .executeTakeFirst();
}
