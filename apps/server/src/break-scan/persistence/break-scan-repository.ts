import {
  BREAK_RULES_VERSION,
  dropLoneSilences,
  hasChanged,
  type BreakCandidate,
  type BreakDetection,
  type ChapterMark,
  type FileState,
} from "@krazitv/media";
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
import {
  CHAPTERS_VERSION,
  findChapters,
  haveChaptersBeenRead,
  saveUnreadChapters,
} from "../../media-items/persistence/media-chapters.js";
import type {
  BreakCheckOutcome,
  BreakCheckRequest,
  BreakCheckTarget,
  BreakEdit,
  BreakEditResult,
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

/** Shown to the owner, who can ask again. */
const FILE_CHANGED_REASON =
  "The file changed or could not be read during the check";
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

  /**
   * Asks for one item to be checked ahead of the rest, even while paused, with
   * all its tries again. An item already waiting keeps its place among those.
   *
   * `onAccepted` runs only for a request that is stored, and inside its
   * transaction, so a check cannot finish between the two.
   */
  request(
    mediaItemId: string,
    now: number,
    onAccepted: () => void,
  ): Promise<BreakCheckRequest> {
    return runImmediateTransaction(this.#db, async (trx) => {
      const item = await trx
        .selectFrom("media_items")
        .select("status")
        .where("id", "=", mediaItemId)
        .where("removed_at", "is", null)
        .executeTakeFirst();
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
      onAccepted();
      return "requested";
    });
  }

  /**
   * Reads the requested item to check next, passing over those being checked,
   * those on a media root that cannot be read, and those that failed and wait
   * for their retry. One whose file went missing since it was asked for keeps
   * waiting too, and is found once a scan sees the file.
   */
  async findNextRequested({
    checkingIds,
    unreadableRootIds,
    now,
  }: {
    checkingIds: readonly string[];
    unreadableRootIds: readonly string[];
    now: number;
  }): Promise<BreakCheckTarget | undefined> {
    const row = await selectTargets(this.#db)
      .innerJoin(
        "media_break_requests as requests",
        "requests.media_item_id",
        "items.id",
      )
      .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
      .where("items.id", "not in", jsonIdList(checkingIds))
      .where("items.media_root_id", "not in", jsonIdList(unreadableRootIds))
      .where((eb) =>
        eb.or([
          eb("scans.state", "is", null),
          eb("scans.state", "!=", "failed"),
          // Asked for since it failed.
          eb("scans.tries", "=", 0),
          eb("scans.finished_at", "<=", now - RETRY_DELAY_MS),
        ]),
      )
      .orderBy("requests.goes_first", "desc")
      .orderBy("requests.requested_at")
      .orderBy("items.id")
      .executeTakeFirst();
    return row && toTarget(row, { isRequested: true });
  }

  /** Lists the files to check unasked on these channels, in the order to check them. */
  findFilesLeft(channelIds: readonly string[], now: number): Promise<string[]> {
    return findFilesLeft(this.#db, channelIds, now);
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
      : toTarget(row, { isRequested: false });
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
   * cut off by a crash is seen to have never ended.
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
      const isOtherFile =
        last?.state === "failed" && !isCheckCurrent(last, target);
      const tries = last === undefined || isOtherFile ? 0 : last.tries;
      if (tries >= MAX_TRIES) {
        await saveCheck(trx, mediaItemId, now, target, {
          kind: "failed",
          reason: NEVER_ENDED_REASON,
        });
        return false;
      }
      await trx
        .insertInto("media_break_scans")
        .values({ media_item_id: mediaItemId, state: "unchecked", tries: 1 })
        .onConflict((conflict) =>
          conflict.column("media_item_id").doUpdateSet({
            tries: tries + 1,
            ...(last?.state === "failed" && {
              state: "unchecked",
              failure_reason: null,
            }),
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
   * Saves how a check ended and ends its request, if it had one, in one
   * transaction. A first failure keeps the request, for the retry. Nothing is
   * written once the item was removed.
   *
   * What was found counts only for the file the check started with, so a file a
   * scan cataloged anew meanwhile is recorded as changed. A scan that only
   * learned the state the check itself read proves no change, but a new length
   * or sound does: the check measured with the old ones. If `isAskedAgain` says
   * the item was asked for since, the request stays for the new file instead.
   * It is read inside the transaction, so no request slips past it.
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
      if (!isSameFile && isAskedAgain()) return;
      // Not the file's fault, and only a retry would measure with the new facts.
      if (!hasSameFacts) await giveBackTry(trx, mediaItemId);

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
      .where("items.removed_at", "is", null)
      // The schema guarantees both facts for an available item.
      .$narrowType<{ duration_ms: number; has_audio: number }>()
  );
}

/** Keeps the row shape inside this module. */
function toTarget(
  row: Awaited<
    ReturnType<ReturnType<typeof selectTargets>["executeTakeFirstOrThrow"]>
  >,
  { isRequested }: Pick<BreakCheckTarget, "isRequested">,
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
    isRequested,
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

/** How a check that is being stored ended, whether or not it said so itself. */
type StoredOutcome =
  | Pick<Extract<BreakCheckOutcome, { kind: "found" }>, "kind" | "found">
  | Pick<Extract<BreakCheckOutcome, { kind: "failed" }>, "kind" | "reason">
  | { kind: "file_changed" };

/** Reads what the last check of an item left, or undefined when it had none. */
function findLastCheck(trx: Kysely<DatabaseSchema>, mediaItemId: string) {
  return trx
    .selectFrom("media_break_scans")
    .select([
      "state",
      "tries",
      "rules_version",
      "probed_file_size as fileSize",
      "probed_file_modified_at as fileModifiedAt",
    ])
    .where("media_item_id", "=", mediaItemId)
    .executeTakeFirst();
}

/**
 * Stores how one check ended, inside the caller's transaction, and ends the
 * item's request unless its retry is still to come. `stamp` names the version
 * of the file that was checked; an unknown one names none, so the row keeps the
 * version it had, and with it what an earlier check of that version found.
 */
async function saveCheck(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  finishedAt: number,
  stamp: FileState["stamp"],
  outcome: StoredOutcome,
): Promise<void> {
  const end =
    outcome.kind === "found"
      ? await saveFound(trx, mediaItemId, outcome.found)
      : await saveFailure(
          trx,
          mediaItemId,
          stamp,
          outcome.kind === "failed" ? outcome.reason : FILE_CHANGED_REASON,
        );
  if (end.state === "checked" || end.tries >= MAX_TRIES) {
    await trx
      .deleteFrom("media_break_requests")
      .where("media_item_id", "=", mediaItemId)
      .execute();
  }
  const columns = {
    ...end,
    ...(isKnownStamp(stamp) && {
      probed_file_size: stamp.fileSize,
      probed_file_modified_at: stamp.fileModifiedAt,
    }),
    finished_at: finishedAt,
  };
  await trx
    .insertInto("media_break_scans")
    .values({ media_item_id: mediaItemId, ...columns })
    .onConflict((conflict) =>
      conflict.column("media_item_id").doUpdateSet(columns),
    )
    .execute();
}

/**
 * Works out the scan columns a failure sets. They are few, so the row keeps
 * what the last successful check stored. If that check was of an earlier
 * version of the file, its rules version goes: the row is about to name the new
 * version, which no check has succeeded on. Once the new version has had every
 * try, what was found in the earlier one goes too, since nothing will replace
 * it and it belongs to another file.
 */
async function saveFailure(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  stamp: FileState["stamp"],
  reason: string,
) {
  const last = await findLastCheck(trx, mediaItemId);
  const hasFoundNothing =
    last === undefined ||
    last.rules_version === null ||
    !isCheckCurrent(last, stamp);
  // None counted means it was asked for during this check, which is then the
  // first try since.
  const tries = Math.max(1, last?.tries ?? 0);
  const isFoundInOtherFile = hasFoundNothing && tries >= MAX_TRIES;
  if (isFoundInOtherFile) await replaceCandidates(trx, mediaItemId, []);
  return {
    ...(hasFoundNothing && { rules_version: null }),
    ...(isFoundInOtherFile && { loudness_lufs: null, took_ms: null }),
    state: "failed" as const,
    tries,
    failure_reason: reason,
  };
}

/**
 * Replaces the item's evidence and works out the scan columns a successful
 * check sets. Silences no chapter mark could use are left out, unless the marks
 * are still to be read: they arrive with a later scan, which does not check the
 * file again.
 */
async function saveFound(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  { candidates, loudnessLufs, tookMs }: BreakDetection,
) {
  const kept = (await haveChaptersBeenRead(trx, mediaItemId))
    ? dropLoneSilences(candidates, await findChapters(trx, mediaItemId))
    : candidates;
  await replaceCandidates(trx, mediaItemId, kept);
  return {
    state: "checked" as const,
    tries: 0,
    rules_version: BREAK_RULES_VERSION,
    loudness_lufs: loudnessLufs,
    took_ms: tookMs,
    failure_reason: null,
  };
}

/** Swaps one item's evidence for new evidence, given in file order. */
async function replaceCandidates(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  candidates: readonly BreakCandidate[],
): Promise<void> {
  await trx
    .deleteFrom("media_break_candidates")
    .where("media_item_id", "=", mediaItemId)
    .execute();
  const rows = candidates.map(
    ({ instantMs, blackMs, silenceMs }, position) => ({
      media_item_id: mediaItemId,
      position,
      instant_ms: instantMs,
      black_ms: blackMs,
      silence_ms: silenceMs,
    }),
  );
  for (const chunk of parameterChunks(rows)) {
    await trx.insertInto("media_break_candidates").values(chunk).execute();
  }
}
