import {
  BREAK_RULES_VERSION,
  dropLoneSilences,
  hasChanged,
  type BreakCandidate,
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
import { isCheckCurrent, isKnownStamp, needsCheck } from "./needs-check.js";
import { readItemBreaks, summarizeBreaks } from "./read-item-breaks.js";

/** Shown to the owner, who can ask again. */
const FILE_CHANGED_REASON =
  "The file changed or could not be read during the check";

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
   * Asks for one item to be checked ahead of the rest, even while paused. An
   * item already waiting keeps its place among those.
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
      onAccepted();
      return "requested";
    });
  }

  /**
   * Reads the requested item to check next, passing over those being checked.
   * One whose file went missing since it was asked for keeps waiting, and is
   * found once a scan sees the file.
   */
  async findNextRequested(
    checkingIds: readonly string[],
  ): Promise<BreakCheckTarget | undefined> {
    const row = await selectTargets(this.#db)
      .innerJoin(
        "media_break_requests as requests",
        "requests.media_item_id",
        "items.id",
      )
      .where("items.id", "not in", jsonIdList(checkingIds))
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
  async findLeft(mediaItemId: string): Promise<BreakCheckTarget | undefined> {
    const row = await selectTargets(this.#db)
      .innerJoin("media_roots as roots", "roots.id", "items.media_root_id")
      .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
      .select([
        "scans.state",
        "scans.probed_file_size as checked_file_size",
        "scans.probed_file_modified_at as checked_file_modified_at",
      ])
      .where("items.id", "=", mediaItemId)
      .where("roots.enabled", "=", toSqliteBoolean(true))
      .executeTakeFirst();
    if (row === undefined || !needsCheck(row)) return undefined;
    return (await this.#usesChapterMarks(mediaItemId))
      ? undefined
      : toTarget(row, { isRequested: false });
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
   * transaction. Nothing is written once the item was removed.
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

      await trx
        .deleteFrom("media_break_requests")
        .where("media_item_id", "=", mediaItemId)
        .execute();
      const columns = {
        ...(await saveOutcome(
          trx,
          mediaItemId,
          // Measured with other facts, so it must not vouch for a state that
          // only the disk gave it, or the file would never be checked again.
          hasSameFacts ? stamp : target,
          isSameFile ? outcome : { kind: "file_changed", stamp },
        )),
        finished_at: finishedAt,
      };
      await trx
        .insertInto("media_break_scans")
        .values({ media_item_id: mediaItemId, ...columns })
        .onConflict((conflict) =>
          conflict.column("media_item_id").doUpdateSet(columns),
        )
        .execute();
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
      .leftJoin("content_facts as content", "content.media_item_id", "items.id")
      .select([
        "items.id",
        "items.media_root_id",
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

/**
 * Replaces the item's evidence if the check found any, and returns the scan
 * columns its outcome sets. A failure sets few, so it keeps what the last
 * successful check stored. If that check was of an earlier version of the file,
 * its rules version goes: the row is about to name the new version, which no
 * check has succeeded on.
 *
 * A check in an unknown state names no version, so the row keeps the one it
 * had, and with it what an earlier check of that version found.
 *
 * Silences no chapter mark could use are left out, unless the marks are still
 * to be read: they arrive with a later scan, which does not check the file
 * again.
 */
async function saveOutcome(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  stamp: FileState["stamp"],
  outcome: BreakCheckOutcome,
) {
  const version = isKnownStamp(stamp) && {
    probed_file_size: stamp.fileSize,
    probed_file_modified_at: stamp.fileModifiedAt,
  };
  if (outcome.kind !== "found") {
    const last = await trx
      .selectFrom("media_break_scans")
      .select([
        "probed_file_size as fileSize",
        "probed_file_modified_at as fileModifiedAt",
      ])
      .where("media_item_id", "=", mediaItemId)
      .executeTakeFirst();
    return {
      ...version,
      ...(last && !isCheckCurrent(last, stamp) && { rules_version: null }),
      state: "failed" as const,
      failure_reason:
        outcome.kind === "failed" ? outcome.reason : FILE_CHANGED_REASON,
    };
  }
  const { candidates, loudnessLufs, tookMs } = outcome.found;
  const kept = (await haveChaptersBeenRead(trx, mediaItemId))
    ? dropLoneSilences(candidates, await findChapters(trx, mediaItemId))
    : candidates;
  await replaceCandidates(trx, mediaItemId, kept);
  return {
    ...version,
    state: "checked" as const,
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
