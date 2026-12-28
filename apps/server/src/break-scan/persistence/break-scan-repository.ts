import {
  BREAK_RULES_VERSION,
  deriveBreakPoints,
  dropLoneSilences,
  hasChanged,
  type BreakCandidate,
} from "@krazitv/media";
import type { Kysely } from "kysely";

import {
  fromSqliteBoolean,
  toSqliteBoolean,
} from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import { runImmediateTransaction } from "../../database/writes/immediate-transaction.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import {
  findChapters,
  haveChaptersBeenRead,
} from "../../media-items/persistence/media-chapters.js";
import type {
  BreakCheckOutcome,
  BreakCheckRequest,
  BreakCheckTarget,
  StoredItemBreaks,
} from "../contracts.js";

/** Shown to the owner, who can ask again. */
const FILE_CHANGED_REASON =
  "The file changed or could not be read during the check";

/**
 * Stores the checks the owner asked for and what each one found. A check is
 * saved whole or not at all, and only while its request still stands: removing
 * the item from the catalog deletes the request.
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
   * Reads the requested item to check next. One whose file went missing since
   * it was asked for keeps waiting, and is found once a scan sees the file.
   */
  async findNextRequested(): Promise<BreakCheckTarget | undefined> {
    const row = await this.#db
      .selectFrom("media_break_requests as requests")
      .innerJoin("media_items as items", "items.id", "requests.media_item_id")
      .leftJoin("content_facts as content", "content.media_item_id", "items.id")
      .select([
        "items.id",
        "items.media_root_id",
        "items.path",
        "items.duration_ms",
        "items.has_audio",
        "items.probed_file_size",
        "items.probed_file_modified_at",
        "content.content_type",
      ])
      .where("items.status", "=", "available")
      .where("items.removed_at", "is", null)
      .orderBy("requests.goes_first", "desc")
      .orderBy("requests.requested_at")
      .orderBy("items.id")
      // The schema guarantees both facts for an available item.
      .$narrowType<{ duration_ms: number; has_audio: number }>()
      .executeTakeFirst();
    return (
      row && {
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
      }
    );
  }

  /**
   * Saves how a check ended and ends its request, in one transaction. Nothing
   * is written once the request is gone, because the item was removed during
   * the check.
   *
   * What was found counts only for the file the check started with, so a file a
   * scan cataloged anew meanwhile is recorded as changed. A scan that only
   * learned a state unknown until then proves no change, but a new length or
   * sound does: the check measured with the old ones. If `isAskedAgain` says
   * the item was asked for since, the request stays for the new file instead.
   * It is read inside the transaction, so no request slips past it.
   */
  finish(
    target: BreakCheckTarget,
    outcome: BreakCheckOutcome,
    finishedAt: number,
    isAskedAgain: () => boolean,
  ): Promise<void> {
    const { mediaItemId, facts, fileSize, fileModifiedAt } = target;
    return runImmediateTransaction(this.#db, async (trx) => {
      const item = await trx
        .selectFrom("media_break_requests as requests")
        .innerJoin("media_items as items", "items.id", "requests.media_item_id")
        .select([
          "items.probed_file_size as fileSize",
          "items.probed_file_modified_at as fileModifiedAt",
          "items.duration_ms",
          "items.has_audio",
        ])
        .where("items.id", "=", mediaItemId)
        .executeTakeFirst();
      if (item === undefined) return;
      const isSameFile =
        outcome.kind !== "file_changed" &&
        !hasChanged(target, item) &&
        item.duration_ms === facts.durationMs &&
        item.has_audio === toSqliteBoolean(facts.hasAudio);
      if (!isSameFile && isAskedAgain()) return;

      await trx
        .deleteFrom("media_break_requests")
        .where("media_item_id", "=", mediaItemId)
        .execute();
      const columns = {
        ...(await saveOutcome(
          trx,
          mediaItemId,
          isSameFile ? outcome : { kind: "file_changed" },
        )),
        finished_at: finishedAt,
        probed_file_size: fileSize,
        probed_file_modified_at: fileModifiedAt,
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

  /**
   * Reads one item's breaks, or undefined when it is not cataloged. Trust comes
   * from today's rules, whichever ones gathered the evidence. One transaction,
   * so evidence and state never come from two different checks.
   */
  read(mediaItemId: string): Promise<StoredItemBreaks | undefined> {
    return this.#db.transaction().execute(async (trx) => {
      const item = await trx
        .selectFrom("media_items as items")
        .leftJoin(
          "content_facts as content",
          "content.media_item_id",
          "items.id",
        )
        .leftJoin(
          "media_break_scans as scans",
          "scans.media_item_id",
          "items.id",
        )
        .leftJoin(
          "media_break_requests as requests",
          "requests.media_item_id",
          "items.id",
        )
        .select([
          "items.duration_ms",
          "content.content_type",
          "scans.state",
          "scans.finished_at",
          "scans.failure_reason",
          "requests.requested_at",
        ])
        .where("items.id", "=", mediaItemId)
        .where("items.removed_at", "is", null)
        .executeTakeFirst();
      if (item === undefined) return undefined;
      const evidence = {
        candidates: await findCandidates(trx, mediaItemId),
        chapters: await findChapters(trx, mediaItemId),
        edits: { addedMs: [], removedMs: [], noBreaks: false },
      };
      return {
        state: item.state ?? "unchecked",
        finishedAt: item.finished_at,
        failureReason: item.failure_reason,
        isRequested: item.requested_at !== null,
        breakPoints:
          // Never probed, so there is no telling where its ends are.
          item.duration_ms === null
            ? []
            : deriveBreakPoints(evidence, {
                durationMs: item.duration_ms,
                isMovie: item.content_type === "movie",
              }),
      };
    });
  }
}

/**
 * Replaces the item's evidence if the check found any, and returns the scan
 * columns its outcome sets. A failure sets few, so it keeps what the last
 * successful check stored.
 *
 * Silences no chapter mark could use are left out, unless the marks are still
 * to be read: they arrive with a later scan, which does not check the file
 * again.
 */
async function saveOutcome(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  outcome: BreakCheckOutcome,
) {
  if (outcome.kind !== "found") {
    return {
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
    state: "checked" as const,
    rules_version: BREAK_RULES_VERSION,
    loudness_lufs: loudnessLufs,
    took_ms: tookMs,
    failure_reason: null,
  };
}

/** Reads one item's stored evidence in file order. */
async function findCandidates(
  db: Kysely<DatabaseSchema>,
  mediaItemId: string,
): Promise<BreakCandidate[]> {
  return db
    .selectFrom("media_break_candidates")
    .select([
      "instant_ms as instantMs",
      "black_ms as blackMs",
      "silence_ms as silenceMs",
    ])
    .where("media_item_id", "=", mediaItemId)
    .orderBy("position")
    .execute();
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
