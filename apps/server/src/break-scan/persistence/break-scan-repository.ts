import {
  BREAK_RULES_VERSION,
  deriveBreakPoints,
  dropLoneSilences,
  type BreakCandidate,
  type BreakDetection,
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
  BreakCheckRequest,
  BreakCheckTarget,
  StoredItemBreaks,
} from "../contracts.js";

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
   */
  request(mediaItemId: string, now: number): Promise<BreakCheckRequest> {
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
   * Replaces the item's evidence with what a check found and ends its request.
   * Silences no chapter mark could use are left out, unless the marks are still
   * to be read: they arrive with a later scan, which does not check the file
   * again.
   */
  saveFound(
    target: BreakCheckTarget,
    { candidates, loudnessLufs, tookMs }: BreakDetection,
    finishedAt: number,
  ): Promise<void> {
    const { mediaItemId } = target;
    return this.#finish(target, async (trx) => {
      const kept = (await haveChaptersBeenRead(trx, mediaItemId))
        ? dropLoneSilences(candidates, await findChapters(trx, mediaItemId))
        : candidates;
      await replaceCandidates(trx, mediaItemId, kept);
      return {
        state: "checked",
        rules_version: BREAK_RULES_VERSION,
        loudness_lufs: loudnessLufs,
        finished_at: finishedAt,
        took_ms: tookMs,
        failure_reason: null,
      };
    });
  }

  /** Records why a check failed and ends its request, keeping earlier evidence. */
  saveFailure(
    target: BreakCheckTarget,
    reason: string,
    finishedAt: number,
  ): Promise<void> {
    return this.#finish(target, async () => ({
      state: "failed",
      finished_at: finishedAt,
      failure_reason: reason,
    }));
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

  /**
   * Ends a check in one transaction: its request goes, and the scan row takes
   * the file's state and the columns `write` returns. Without the request the
   * item was removed during the check, so nothing is written.
   */
  #finish(
    { mediaItemId, fileSize, fileModifiedAt }: BreakCheckTarget,
    write: (
      trx: Kysely<DatabaseSchema>,
    ) => Promise<{ state: "checked" | "failed" } & Partial<ScanColumns>>,
  ): Promise<void> {
    return runImmediateTransaction(this.#db, async (trx) => {
      const { numDeletedRows } = await trx
        .deleteFrom("media_break_requests")
        .where("media_item_id", "=", mediaItemId)
        .executeTakeFirstOrThrow();
      if (numDeletedRows === 0n) return;
      const columns = {
        ...(await write(trx)),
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
}

/** The scan-row columns a finished check may set besides its state. */
interface ScanColumns {
  rules_version: number;
  loudness_lufs: number | null;
  finished_at: number;
  took_ms: number;
  failure_reason: string | null;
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
