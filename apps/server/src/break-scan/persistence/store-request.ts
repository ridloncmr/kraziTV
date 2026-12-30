import type { Kysely } from "kysely";

import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import type {
  BreakCheckRequest,
  BreakSummary,
  CheckNextRequest,
} from "../contracts.js";
import {
  CHECK_COLUMNS,
  isRequestWaiting,
  needsCheck,
  type RequestRow,
} from "./needs-check.js";
import { summarizeBreaks, summarizeBreaksWithin } from "./read-item-breaks.js";

/**
 * Stores that one item is to be checked ahead of the rest, even while paused,
 * even if its own marks are enough, with all its tries again, inside the
 * caller's transaction. An item already asked for this way keeps its place among
 * those; one asked for in another way before takes its place as of now.
 */
export async function storeRequest(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  now: number,
): Promise<BreakCheckRequest> {
  const item = await findItem(trx, mediaItemId);
  if (typeof item === "string") return item;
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
  await giveTriesBack(trx, [mediaItemId]);
  return "requested";
}

/**
 * Stores that some cataloged items are to be checked, each with all its tries
 * again, inside the caller's transaction. They wait their turn, and a pause holds
 * them up. A request only ever adds to an earlier one: it keeps that one's place,
 * and whichever of the two includes files whose own marks are enough counts. The
 * caller sends no more items at once than fit in one statement.
 */
export async function storeRequests(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  includesChapterMarks: boolean,
  now: number,
): Promise<void> {
  await trx
    .insertInto("media_break_requests")
    .values(
      mediaItemIds.map((id) => ({
        media_item_id: id,
        goes_first: toSqliteBoolean(false),
        runs_while_paused: toSqliteBoolean(false),
        includes_chapter_marks: toSqliteBoolean(includesChapterMarks),
        requested_at: now,
      })),
    )
    .onConflict((conflict) =>
      includesChapterMarks
        ? conflict
            .column("media_item_id")
            .doUpdateSet({ includes_chapter_marks: toSqliteBoolean(true) })
        : conflict.column("media_item_id").doNothing(),
    )
    .execute();
  await giveTriesBack(trx, mediaItemIds);
}

/**
 * Has items start over with every try. One that failed reads as unchecked from
 * here on, not only once its check starts: a failed one waits an hour whatever
 * its tries say.
 */
async function giveTriesBack(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<void> {
  await trx
    .updateTable("media_break_scans")
    .set({ tries: 0 })
    .where("media_item_id", "in", jsonIdList(mediaItemIds))
    .execute();
  await trx
    .updateTable("media_break_scans")
    .set({ state: "unchecked", failure_reason: null })
    .where("media_item_id", "in", jsonIdList(mediaItemIds))
    .where("state", "=", "failed")
    .execute();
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
  if (typeof item === "string") return item;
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
 * else changes for their files: they are no shows, their own marks are enough, or
 * they are back at a version that failed every try, and the owner did not ask for
 * a file of the last two kinds outright.
 *
 * Their files and requests may have changed since they were read, so each is
 * judged again under the write authority that ends it. One whose file is waiting
 * by then stays, and is found when the caller asks again.
 */
export async function endNeedlessRequests(
  db: Kysely<DatabaseSchema>,
  requests: readonly StoredRequest[],
): Promise<boolean> {
  const breaks = await summarizeBreaks(
    db,
    requests
      .filter((row) => row.includes_chapter_marks === 0)
      .map(({ id }) => id),
  );
  const firstWaiting = requests.findIndex((row) => isWanted(row, breaks));
  const needless =
    firstWaiting < 0 ? requests : requests.slice(0, firstWaiting);
  if (needless.length === 0) return false;
  await runImmediateTransaction(db, async (trx) => {
    const rows = await findStoredRequests(
      trx,
      needless.map(({ id }) => id),
    );
    const breaksNow = await summarizeBreaksWithin(
      trx,
      rows.map(({ id }) => id),
    );
    const ended = rows.filter((row) => !isWanted(row, breaksNow));
    await trx
      .deleteFrom("media_break_requests")
      .where("media_item_id", "in", jsonIdList(ended.map(({ id }) => id)))
      .execute();
  });
  return true;
}

/** One request with what the last check of its file left. */
type StoredRequest = RequestRow & { id: string };

/** Whether a request still has a check coming, however long its retry is off. */
function isWanted(
  row: StoredRequest,
  breaks: ReadonlyMap<string, BreakSummary>,
): boolean {
  const usesChapterMarks = breaks.get(row.id)?.usesChapterMarks ?? false;
  return isRequestWaiting(row, usesChapterMarks, Infinity);
}

/** Reads the requests for some items that can end with no check made. */
function findStoredRequests(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<StoredRequest[]> {
  return trx
    .selectFrom("media_break_requests as requests")
    .innerJoin("media_items as items", "items.id", "requests.media_item_id")
    .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
    .select([
      "items.id",
      "items.probed_file_size",
      "items.probed_file_modified_at",
      "items.effective_clip_type",
      "requests.includes_chapter_marks",
      ...CHECK_COLUMNS,
    ])
    .where("items.id", "in", jsonIdList(mediaItemIds))
    .where((eb) =>
      eb.or([
        eb("requests.includes_chapter_marks", "=", toSqliteBoolean(false)),
        eb("items.effective_clip_type", "!=", "show"),
      ]),
    )
    .execute();
}

/** Reads what decides how to store a request for one item, or why none can be. */
async function findItem(trx: Kysely<DatabaseSchema>, mediaItemId: string) {
  const item = await trx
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
      "items.effective_clip_type",
      "items.probed_file_size",
      "items.probed_file_modified_at",
      ...CHECK_COLUMNS,
      "requests.includes_chapter_marks",
      "roots.enabled",
    ])
    .where("items.id", "=", mediaItemId)
    .where("items.removed_at", "is", null)
    .executeTakeFirst();
  if (item === undefined) return "not_found";
  if (item.status !== "available") return "unavailable";
  return item.effective_clip_type === "show" ? item : "not_a_show";
}
