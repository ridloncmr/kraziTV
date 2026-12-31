import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import { hasChanged, type ChapterMark, type FileState } from "@krazitv/media";
import type { Kysely } from "kysely";

import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import {
  jsonIdList,
  parameterChunks,
} from "../../database/writes/parameter-chunks.js";
import { isShow } from "../../media-items/persistence/item-conditions.js";
import { saveUnreadChapters } from "../../media-items/persistence/media-chapters.js";
import type {
  AskedFiles,
  AskedFilesCount,
  AskedFilesRefusal,
  BreakCheckOutcome,
  BreakCheckRequest,
  BreakCheckTarget,
  BreakEdit,
  BreakEditResult,
  CheckNextRequest,
  FileLeft,
  MeasuringStart,
  ScannedFiles,
  StoredItemBreaks,
  UnmeasuredFile,
} from "../contracts.js";
import {
  findUnmeasured,
  findUnmeasuredTarget,
} from "../loudness/find-unmeasured.js";
import {
  giveBackMeasuring,
  startMeasuring,
} from "../loudness/measuring-tries.js";
import { saveLoudness } from "../loudness/save-loudness.js";
import { countScannedFiles } from "../order/count-scanned-files.js";
import { findAskedFiles, chooseAskedFiles } from "../order/find-asked-files.js";
import { findChannelShows } from "../order/find-channel-shows.js";
import { findFilesLeft } from "../order/find-files-left.js";
import { applyBreakEdit } from "./apply-break-edit.js";
import {
  findLeft,
  findNextRequested,
  usesChapterMarks,
} from "./find-check-target.js";
import {
  isCheckCurrent,
  isKnownStamp,
  MAX_TRIES,
  RETRY_DELAY_MS,
} from "./needs-check.js";
import { readItemBreaks } from "./read-item-breaks.js";
import { findLastCheck, saveCheck } from "./save-check.js";
import {
  storeCheckNext,
  storeRequest,
  storeRequests,
} from "./store-request.js";

/** Shown to the owner, who can ask again. */
const NEVER_ENDED_REASON = "kraziTV stopped during the last check of this file";

/**
 * Stores the checks the owner asked for, what each check found, how loud clips
 * are, and the owner's edits, and reads which file to check next. A check is
 * saved whole or not at all, and only while its item is still cataloged.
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
   * Moves one waiting item to the front, as `storeCheckNext` says. The channels
   * are those whose shows are checked unasked. `onAccepted` runs as it does for a
   * request.
   */
  async checkNext(
    mediaItemId: string,
    channelIds: readonly string[],
    now: number,
    onAccepted: () => void,
  ): Promise<CheckNextRequest> {
    // Read first, since the marks take a transaction of their own.
    const shows = await findChannelShows(this.#db, channelIds, now);
    const isChannelShow = shows.includes(mediaItemId);
    const hasEnoughMarks = await usesChapterMarks(this.#db, mediaItemId);
    return runImmediateTransaction(this.#db, async (trx) => {
      const answer = await storeCheckNext(
        trx,
        mediaItemId,
        { isChannelShow, usesChapterMarks: hasEnoughMarks },
        now,
      );
      if (answer === "requested") onAccepted();
      return answer;
    });
  }

  /**
   * Asks for every file named that `chooseAskedFiles` chooses, and answers how many
   * that is, or what does not exist. `onAccepted` runs inside each transaction
   * that stores some, as it does for one request.
   *
   * It goes a few hundred files at a time and lets the server do other work
   * between, as every channel on the air shares this thread. One that fails half
   * way leaves the first files asked for, and asking again does no harm.
   * Free places are filled from the first files stored, so those few may not be
   * the soonest to air of all.
   */
  async requestMany(
    files: AskedFiles,
    includesChapterMarks: boolean,
    now: number,
    onAccepted: (mediaItemIds: readonly string[]) => void,
  ): Promise<number | AskedFilesRefusal> {
    const named = await findAskedFiles(this.#db, files);
    if ("kind" in named) return named;
    const includesAll = includesChapterMarks || files.kind === "items";
    let fileCount = 0;
    for (const chunk of parameterChunks(named)) {
      await yieldToEventLoop();
      fileCount += await runImmediateTransaction(this.#db, async (trx) => {
        const chosen = await chooseAskedFiles(trx, files.kind, chunk);
        const asked = includesAll
          ? [...chosen.needed, ...chosen.usingMarks]
          : chosen.needed;
        if (asked.length === 0) return 0;
        await storeRequests(trx, asked, includesAll, now);
        onAccepted(asked);
        return asked.length;
      });
    }
    return fileCount;
  }

  /** Counts what `requestMany` would ask for, writing nothing. */
  async countAsked(
    files: AskedFiles,
  ): Promise<AskedFilesCount | AskedFilesRefusal> {
    const named = await findAskedFiles(this.#db, files);
    if ("kind" in named) return named;
    const count = {
      fileCount: 0,
      chapterMarkFileCount: 0,
      unreadChapterFileCount: 0,
    };
    for (const chunk of parameterChunks(named)) {
      await yieldToEventLoop();
      const chosen = await this.#db
        .transaction()
        .execute((trx) => chooseAskedFiles(trx, files.kind, chunk));
      count.fileCount += chosen.needed.length;
      count.chapterMarkFileCount += chosen.usingMarks.length;
      count.unreadChapterFileCount += chosen.unreadCount;
    }
    return count;
  }

  /** Counts the files of a media scan that wait for a check, as `countScannedFiles` says. */
  countScanned(
    channelIds: readonly string[],
    scanned: ScannedFiles,
    now: number,
  ): Promise<number> {
    return countScannedFiles(this.#db, channelIds, scanned, now);
  }

  /** Reads the requested item to check next, as `findNextRequested` says. */
  findNextRequested(
    waiting: Parameters<typeof findNextRequested>[1],
  ): ReturnType<typeof findNextRequested> {
    return findNextRequested(this.#db, waiting);
  }

  /**
   * Lists the files to check unasked on these channels, in the order to check
   * them, without those on a media root that cannot be read.
   */
  findFilesLeft(
    channelIds: readonly string[],
    now: number,
    unreadableRootIds: readonly string[],
  ): Promise<FileLeft[]> {
    return findFilesLeft(this.#db, channelIds, now, unreadableRootIds);
  }

  /** Reads one of the files `findFilesLeft` listed, as `findLeft` says. */
  findLeft(
    mediaItemId: string,
    now: number,
  ): Promise<BreakCheckTarget | undefined> {
    return findLeft(this.#db, mediaItemId, now);
  }

  /** Lists the files whose loudness is to be measured, as `findUnmeasured` says. */
  findUnmeasured(): Promise<UnmeasuredFile[]> {
    return findUnmeasured(this.#db);
  }

  /** Reads one of those files, as `findUnmeasuredTarget` says. */
  findUnmeasuredTarget(
    mediaItemId: string,
  ): Promise<BreakCheckTarget | undefined> {
    return findUnmeasuredTarget(this.#db, mediaItemId);
  }

  /** Counts a try of measuring one of them, as `startMeasuring` says. */
  startMeasuring(
    target: BreakCheckTarget,
    now: number,
  ): Promise<MeasuringStart> {
    return runImmediateTransaction(this.#db, (trx) =>
      startMeasuring(trx, target, now),
    );
  }

  /** Gives back the try of a measuring that says nothing about its file. */
  giveBackMeasuring(mediaItemId: string): Promise<void> {
    return giveBackMeasuring(this.#db, mediaItemId);
  }

  /** Stores how measuring one of them ended, as `saveLoudness` says. */
  saveLoudness(
    target: BreakCheckTarget,
    loudnessLufs: number | null,
    readStamp: FileState["stamp"],
    measuredAt: number,
  ): Promise<void> {
    return saveLoudness(this.#db, target, loudnessLufs, readStamp, measuredAt);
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
   * have been stored. One removed since it was chosen, or no show any more, is
   * not checked either.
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
        .where(isShow)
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

  /** Tells which of some items are no shows, so that nothing airs inside them. */
  async findNonShows(mediaItemIds: readonly string[]): Promise<Set<string>> {
    const rows = await this.#db
      .selectFrom("media_items")
      .select("id")
      .where("id", "in", jsonIdList(mediaItemIds))
      .where((eb) => eb.not(isShow(eb)))
      .execute();
    return new Set(rows.map(({ id }) => id));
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
    return usesChapterMarks(this.#db, mediaItemId);
  }

  /**
   * Saves how a check ended in one transaction, and with it whether its request
   * is over, as `saveCheck` decides. Nothing is stored once the item was
   * removed or is no show any more: its check was about to be stopped, so it
   * gets its try back like any that was.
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
        .where(isShow)
        .executeTakeFirst();
      if (item === undefined) return giveBackTry(trx, mediaItemId);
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
  async read(
    mediaItemId: string,
    now: number,
  ): Promise<StoredItemBreaks | undefined> {
    const items = await readItemBreaks(this.#db, [mediaItemId], now);
    return items.get(mediaItemId);
  }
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
