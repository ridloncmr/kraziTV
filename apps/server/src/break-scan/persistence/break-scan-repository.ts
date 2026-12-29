import { hasChanged, type ChapterMark } from "@krazitv/media";
import { sql, type Kysely } from "kysely";

import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import {
  CHAPTERS_VERSION,
  saveUnreadChapters,
} from "../../media-items/persistence/media-chapters.js";
import type {
  BreakCheckOutcome,
  BreakCheckRequest,
  BreakCheckTarget,
  BreakEdit,
  BreakEditResult,
  CheckNextRequest,
  StoredItemBreaks,
} from "../contracts.js";
import { findFilesLeft } from "../order/find-files-left.js";
import { applyBreakEdit } from "./apply-break-edit.js";
import {
  isCheckCurrent,
  isKnownStamp,
  MAX_TRIES,
  needsCheck,
  RETRY_DELAY_MS,
} from "./needs-check.js";
import { readItemBreaks, summarizeBreaks } from "./read-item-breaks.js";
import { findLastCheck, saveCheck } from "./save-check.js";
import { storeCheckNext, storeRequest } from "./store-request.js";

/** Shown to the owner, who can ask again. */
const NEVER_ENDED_REASON = "kraziTV stopped during the last check of this file";

/**
 * Stores the checks the owner asked for, what each check found, and the owner's
 * edits, and reads which file to check next. A check is saved whole or not at
 * all, and only while its item is still cataloged.
 */
export class BreakScanRepository {
  readonly #db: Kysely<DatabaseSchema>;

  // The database is injected so tests run against a temporary one.
  constructor(db: Kysely<DatabaseSchema>) {
    this.#db = db;
  }

  /** Whether the owner has paused the checks, as last stored. */
  async readPaused(): Promise<boolean> {
    const row = await this.#db
      .selectFrom("server_settings")
      .select("break_scan_paused")
      .executeTakeFirstOrThrow();
    return fromSqliteBoolean(row.break_scan_paused);
  }

  /** Stores the pause or its end, so that it lasts through a restart. */
  async savePaused(isPaused: boolean): Promise<void> {
    await this.#db
      .updateTable("server_settings")
      .set({ break_scan_paused: toSqliteBoolean(isPaused) })
      .execute();
  }

  /**
   * Asks for one item to be checked, as `storeRequest` says. `onAccepted` runs
   * only for a request that is stored, and inside its transaction, so a check
   * cannot finish between the two.
   */
  request(
    mediaItemId: string,
    now: number,
    onAccepted: () => void,
  ): Promise<BreakCheckRequest> {
    return runImmediateTransaction(this.#db, async (trx) => {
      const answer = await storeRequest(trx, mediaItemId, now);
      if (answer === "requested") onAccepted();
      return answer;
    });
  }

  /**
   * Moves one waiting item to the front, as `storeCheckNext` says. `onAccepted`
   * runs as it does for a request.
   */
  async checkNext(
    mediaItemId: string,
    now: number,
    onAccepted: () => void,
  ): Promise<CheckNextRequest> {
    // Read first, since that takes a transaction of its own.
    const usesChapterMarks = await this.#usesChapterMarks(mediaItemId);
    return runImmediateTransaction(this.#db, async (trx) => {
      const answer = await storeCheckNext(
        trx,
        mediaItemId,
        usesChapterMarks,
        now,
      );
      if (answer === "requested") onAccepted();
      return answer;
    });
  }

  /**
   * Reads the requested item to check next, passing over the ones given, those
   * on a media root that cannot be read, and those that failed, until their
   * retry is due or the file changes. One a scan marked missing since it was
   * asked for keeps waiting too, and is found once a scan sees the file. While
   * paused, only those the owner wants checked even then are read.
   *
   * Files to check at once go before those only moved to the front. The first
   * keep the order they were asked for in; of the others the last one moved is
   * in front, as the owner just put it there.
   *
   * This runs before every check, so it does nothing more when there is no
   * request, and otherwise starts from those rather than the whole catalog.
   */
  async findNextRequested({
    exceptIds,
    unreadableRootIds,
    isPaused,
    now,
  }: {
    exceptIds: readonly string[];
    unreadableRootIds: readonly string[];
    isPaused: boolean;
    now: number;
  }): Promise<BreakCheckTarget | undefined> {
    const requests = await this.#db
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
    const row = await selectTargets(this.#db)
      .innerJoin(
        "media_break_requests as requests",
        "requests.media_item_id",
        "items.id",
      )
      .select("requests.runs_while_paused")
      .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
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
      .orderBy("requests.goes_first", "desc")
      .orderBy("requests.runs_while_paused", "desc")
      .orderBy((eb) =>
        eb
          .case()
          .when(
            eb.and([
              eb("requests.goes_first", "=", toSqliteBoolean(true)),
              eb("requests.runs_while_paused", "=", toSqliteBoolean(false)),
            ]),
          )
          .then(eb("requests.requested_at", "*", -1))
          .else(eb.ref("requests.requested_at"))
          .end(),
      )
      .orderBy("items.id")
      // Without it every request's row is read out, and there may be thousands.
      .limit(1)
      .executeTakeFirst();
    return (
      row &&
      toTarget(row, {
        isRequested: true,
        runsWhilePaused: fromSqliteBoolean(row.runs_while_paused),
      })
    );
  }

  /**
   * Lists the files to check unasked on these channels, in the order to check
   * them, without those on a media root that cannot be read.
   */
  findFilesLeft(
    channelIds: readonly string[],
    now: number,
    unreadableRootIds: readonly string[],
  ): Promise<string[]> {
    return findFilesLeft(this.#db, channelIds, now, unreadableRootIds);
  }

  /**
   * Reads one of the files `findFilesLeft` listed, or nothing when it no longer
   * needs a check: that list was made a while ago, and its chapter marks may
   * have been read or become breaks enough since.
   */
  async findLeft(
    mediaItemId: string,
    now: number,
  ): Promise<BreakCheckTarget | undefined> {
    const row = await selectTargets(this.#db)
      .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
      .select([
        "scans.state",
        "scans.tries",
        "scans.finished_at",
        "scans.probed_file_size as checked_file_size",
        "scans.probed_file_modified_at as checked_file_modified_at",
      ])
      .where("items.id", "=", mediaItemId)
      .where("roots.enabled", "=", toSqliteBoolean(true))
      .executeTakeFirst();
    if (row === undefined || !needsCheck(row, now)) return undefined;
    return (await this.#usesChapterMarks(mediaItemId))
      ? undefined
      : toTarget(row, { isRequested: false, runsWhilePaused: false });
  }

  /**
   * Reads when the next failed file is due its retry, of those not due by
   * `after`. It may be a file nobody wants checked any more.
   */
  async findNextRetryAt(after: number): Promise<number | undefined> {
    const row = await this.#db
      .selectFrom("media_break_scans")
      .select((eb) => eb.fn.min("finished_at").as("failedAt"))
      .where("state", "=", "failed")
      .where("tries", "<", MAX_TRIES)
      .where("finished_at", ">", after - RETRY_DELAY_MS)
      .executeTakeFirst();
    const failedAt = row?.failedAt ?? null;
    return failedAt === null ? undefined : failedAt + RETRY_DELAY_MS;
  }

  /**
   * Counts a try as its check starts, so a file that crashes the server cannot
   * do so forever, and answers whether to go on. One that has had every try is
   * given up instead: kraziTV stopped during the last one, or its end would
   * have been stored. One removed since it was chosen is not checked either.
   *
   * A retry leaves the item unchecked rather than failed until it ends, so one
   * cut off by a crash is seen to have never ended. The row names the version of
   * the file its tries are of from the start of the first one: a check that
   * never ends could not name it, and the tries would count against the next
   * version, or, if they did not, a version that crashes would never run out.
   */
  startTry(target: BreakCheckTarget, now: number): Promise<boolean> {
    const { mediaItemId } = target;
    return runImmediateTransaction(this.#db, async (trx) => {
      const item = await trx
        .selectFrom("media_items")
        .select("id")
        .where("id", "=", mediaItemId)
        .where("removed_at", "is", null)
        .executeTakeFirst();
      if (item === undefined) return false;
      const last = await findLastCheck(trx, mediaItemId);
      // What an earlier version of the file did says nothing about this one.
      const isOtherFile = last !== undefined && !isCheckCurrent(last, target);
      const tries = last === undefined || isOtherFile ? 0 : last.tries;
      if (tries >= MAX_TRIES) {
        await saveCheck(trx, mediaItemId, now, target, {
          kind: "failed",
          reason: NEVER_ENDED_REASON,
        });
        return false;
      }
      const version = {
        probed_file_size: target.fileSize,
        probed_file_modified_at: target.fileModifiedAt,
      };
      await trx
        .insertInto("media_break_scans")
        .values({
          media_item_id: mediaItemId,
          state: "unchecked",
          tries: 1,
          ...(isKnownStamp(target) && version),
        })
        .onConflict((conflict) =>
          conflict.column("media_item_id").doUpdateSet({
            tries: tries + 1,
            ...((isOtherFile || last?.state === "failed") && {
              state: "unchecked",
              failure_reason: null,
            }),
            // No check has succeeded on the version the row now names.
            ...(isOtherFile && { ...version, rules_version: null }),
          }),
        )
        .execute();
      return true;
    });
  }

  /** Gives back the try of a check that says nothing about its file. */
  giveBackTry(mediaItemId: string): Promise<void> {
    return giveBackTry(this.#db, mediaItemId);
  }

  /**
   * Stores the chapters read from a file no scan had read them from, and
   * answers whether they are breaks enough to leave the file unchecked.
   */
  async saveChapters(
    mediaItemId: string,
    chapters: readonly ChapterMark[],
  ): Promise<boolean> {
    await runImmediateTransaction(this.#db, (trx) =>
      saveUnreadChapters(trx, mediaItemId, chapters),
    );
    return this.#usesChapterMarks(mediaItemId);
  }

  /**
   * Saves how a check ended in one transaction, and with it whether its request
   * is over, as `saveCheck` decides. Nothing is written once the item was
   * removed.
   *
   * What was found counts only for the file the check started with, so a file a
   * scan cataloged anew meanwhile is recorded as changed. A scan that only
   * learned the state the check itself read proves no change, but a new length
   * or sound does: the check measured with the old ones. Such a file gets its
   * try back, so it is looked at every hour until it is the cataloged one again
   * or a scan catalogs it. If `isAskedAgain` says it was asked for since, nothing
   * is stored and it need not wait. That is read inside the transaction, so no
   * request slips past it.
   */
  finish(
    target: BreakCheckTarget,
    outcome: BreakCheckOutcome,
    finishedAt: number,
    isAskedAgain: () => boolean,
  ): Promise<void> {
    const { mediaItemId, facts } = target;
    const stamp = isKnownStamp(target) ? target : outcome.stamp;
    return runImmediateTransaction(this.#db, async (trx) => {
      const item = await trx
        .selectFrom("media_items")
        .select([
          "probed_file_size as fileSize",
          "probed_file_modified_at as fileModifiedAt",
          "duration_ms",
          "has_audio",
        ])
        .where("id", "=", mediaItemId)
        .where("removed_at", "is", null)
        .executeTakeFirst();
      if (item === undefined) return;
      const hasSameFacts =
        item.duration_ms === facts.durationMs &&
        item.has_audio === toSqliteBoolean(facts.hasAudio);
      const isSameFile =
        outcome.kind !== "file_changed" &&
        hasSameFacts &&
        !hasChanged(stamp, item);
      if (!isSameFile) {
        await giveBackTry(trx, mediaItemId);
        if (isAskedAgain()) return;
      }

      await saveCheck(
        trx,
        mediaItemId,
        finishedAt,
        // Measured with other facts, so it must not vouch for a state that
        // only the disk gave it.
        hasSameFacts ? stamp : target,
        isSameFile ? outcome : { kind: "file_changed" },
      );
    });
  }

  /** Stores one owner's edit under write authority. No check ever undoes it. */
  edit(mediaItemId: string, edit: BreakEdit): Promise<BreakEditResult> {
    return runImmediateTransaction(this.#db, (trx) =>
      applyBreakEdit(trx, mediaItemId, edit),
    );
  }

  /** Reads one item's breaks, or undefined when it is not cataloged. */
  async read(mediaItemId: string): Promise<StoredItemBreaks | undefined> {
    const items = await readItemBreaks(this.#db, [mediaItemId]);
    return items.get(mediaItemId);
  }

  /** Whether one item's own marks are breaks enough, by the rule every list uses. */
  async #usesChapterMarks(mediaItemId: string): Promise<boolean> {
    const breaks = await summarizeBreaks(this.#db, [mediaItemId]);
    return breaks.get(mediaItemId)?.usesChapterMarks ?? false;
  }
}

/** Starts a read of what a check needs to know of each file that can be checked. */
function selectTargets(db: Kysely<DatabaseSchema>) {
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

/** Keeps the row shape inside this module. */
function toTarget(
  row: Awaited<
    ReturnType<ReturnType<typeof selectTargets>["executeTakeFirstOrThrow"]>
  >,
  asked: Pick<BreakCheckTarget, "isRequested" | "runsWhilePaused">,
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

/** Counts one try less, unless a request made meanwhile gave back every one. */
async function giveBackTry(
  db: Kysely<DatabaseSchema>,
  mediaItemId: string,
): Promise<void> {
  await db
    .updateTable("media_break_scans")
    .set((eb) => ({ tries: eb("tries", "-", 1) }))
    .where("media_item_id", "=", mediaItemId)
    .where("tries", ">", 0)
    .execute();
}
