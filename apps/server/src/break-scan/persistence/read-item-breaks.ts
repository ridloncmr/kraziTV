import {
  deriveBreakPoints,
  hasChanged,
  hasEnoughChapterMarks,
  type BreakCandidate,
  type BreakPoint,
} from "@krazitv/media";
import { sql, type Kysely } from "kysely";

import { fromNullableSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaBreakEditTable } from "../../database/schema/media-break-edit-table.js";
import { jsonIdList } from "../../database/writes/parameter-chunks.js";
import { findChaptersByItem } from "../../media-items/persistence/media-chapters.js";
import type { BreakSummary, StoredItemBreaks } from "../contracts.js";
import { isCheckCurrent, isRequestWaiting } from "./needs-check.js";

/**
 * Reads the breaks of any number of items, by ID; one not cataloged is left
 * out. Trust comes from today's rules, whichever ones gathered the evidence.
 * `now` tells whether a failed one's retry is due.
 * One transaction, so evidence and state never come from two different checks.
 */
export async function readItemBreaks(
  db: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
  now: number,
): Promise<Map<string, StoredItemBreaks>> {
  const { items, candidates, chapters, edits } = await db
    .transaction()
    .execute(async (trx) => ({
      items: await findItems(trx, mediaItemIds),
      candidates: await findCandidates(trx, mediaItemIds),
      chapters: await findChaptersByItem(trx, mediaItemIds),
      edits: await findEdits(trx, mediaItemIds),
    }));

  // Outside the transaction, which every other query waits for.
  return new Map(
    items.map((item) => {
      const marks = chapters.get(item.id) ?? [];
      const own = edits.get(item.id) ?? [];
      const noBreaks = fromNullableSqliteBoolean(item.no_breaks) ?? false;
      const catalogStamp = {
        fileSize: item.probed_file_size,
        fileModifiedAt: item.probed_file_modified_at,
      };
      const isCurrent = isCheckCurrent(
        {
          fileSize: item.checked_file_size,
          fileModifiedAt: item.checked_file_modified_at,
        },
        catalogStamp,
      );
      const stored = {
        state: item.state ?? "unchecked",
        finishedAt: item.finished_at,
        failureReason: item.failure_reason,
        noBreaks,
        isEdited: noBreaks || own.length > 0,
        // A file kept whole has no break point that could have moved.
        isFileChanged:
          !noBreaks &&
          own.length > 0 &&
          hasChanged(
            {
              fileSize: item.edited_file_size,
              fileModifiedAt: item.edited_file_modified_at,
            },
            catalogStamp,
          ),
      };
      const { includes_chapter_marks } = item;
      const isRequested = (usesChapterMarks: boolean) =>
        includes_chapter_marks !== null &&
        isRequestWaiting(
          { ...item, includes_chapter_marks },
          usesChapterMarks,
          now,
        );
      // Never probed, so there is no telling where its ends are.
      if (item.duration_ms === null) {
        return [
          item.id,
          {
            ...stored,
            isRequested: isRequested(false),
            usesChapterMarks: false,
            isChecked: false,
            breakPoints: [],
          },
        ];
      }
      const facts = {
        durationMs: item.duration_ms,
        isMovie: item.content_type === "movie",
      };
      const isChecked = item.rules_version !== null && isCurrent;
      const usesChapterMarks =
        !isChecked && hasEnoughChapterMarks(marks, facts);
      const evidence = {
        // Its marks replace what was found in an earlier version of the file,
        // which no unasked check would ever clear.
        candidates: usesChapterMarks ? [] : (candidates.get(item.id) ?? []),
        chapters: marks,
        edits: {
          addedMs: instantsOf(own, "added"),
          removedMs: instantsOf(own, "removed"),
          noBreaks,
        },
      };
      return [
        item.id,
        {
          ...stored,
          isRequested: isRequested(usesChapterMarks),
          usesChapterMarks,
          isChecked,
          breakPoints: deriveBreakPoints(evidence, facts),
        },
      ];
    }),
  );
}

/**
 * Counts the trusted break points of any number of items, by ID, in a fixed
 * number of statements. The only place they are counted: a rule repeated in SQL
 * could disagree with what `readItemBreaks` shows.
 */
export async function summarizeBreaks(
  db: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<Map<string, BreakSummary>> {
  // Nothing counted here depends on the time.
  const items = await readItemBreaks(db, mediaItemIds, 0);
  return new Map(
    [...items].map(([id, { breakPoints, usesChapterMarks, isChecked }]) => [
      id,
      {
        trustedCount: countTrusted(breakPoints),
        usesChapterMarks,
        isChecked,
      },
    ]),
  );
}

/** Counts the break points good enough to use. */
export function countTrusted(breakPoints: readonly BreakPoint[]): number {
  return breakPoints.filter(({ trust }) => trust === "trusted").length;
}

/** Reads what the rules need to know of each cataloged item, and its last check. */
function findItems(trx: Kysely<DatabaseSchema>, ids: readonly string[]) {
  return (
    trx
      .selectFrom("media_items as items")
      .leftJoin("content_facts as content", "content.media_item_id", "items.id")
      .leftJoin("media_break_scans as scans", "scans.media_item_id", "items.id")
      .leftJoin(
        "media_break_requests as requests",
        "requests.media_item_id",
        "items.id",
      )
      .select([
        "items.id",
        "items.duration_ms",
        "items.probed_file_size",
        "items.probed_file_modified_at",
        "content.content_type",
        "scans.state",
        "scans.tries",
        "scans.finished_at",
        "scans.failure_reason",
        "scans.rules_version",
        "scans.probed_file_size as checked_file_size",
        "scans.probed_file_modified_at as checked_file_modified_at",
        "scans.no_breaks",
        "scans.edited_file_size",
        "scans.edited_file_modified_at",
        "requests.includes_chapter_marks",
      ])
      .where("items.id", "in", jsonIdList(ids))
      // The plus is there for the reason `selectTargets` gives.
      .where(sql`+items.removed_at`, "is", null)
      .execute()
  );
}

/** Reads each item's stored evidence in file order. */
async function findCandidates(
  trx: Kysely<DatabaseSchema>,
  ids: readonly string[],
): Promise<Map<string, BreakCandidate[]>> {
  const rows = await trx
    .selectFrom("media_break_candidates")
    .select([
      "media_item_id as mediaItemId",
      "instant_ms as instantMs",
      "black_ms as blackMs",
      "silence_ms as silenceMs",
    ])
    .where("media_item_id", "in", jsonIdList(ids))
    .orderBy("media_item_id")
    .orderBy("position")
    .execute();
  const byItem = new Map<string, BreakCandidate[]>();
  for (const [id, own] of Map.groupBy(rows, (row) => row.mediaItemId)) {
    // Every field but the ID, which would otherwise reach the API.
    byItem.set(
      id,
      own.map(({ mediaItemId: _, ...candidate }) => candidate),
    );
  }
  return byItem;
}

/** Reads each item's owner edits. */
async function findEdits(
  trx: Kysely<DatabaseSchema>,
  ids: readonly string[],
): Promise<Map<string, MediaBreakEditTable[]>> {
  const rows = await trx
    .selectFrom("media_break_edits")
    .selectAll()
    .where("media_item_id", "in", jsonIdList(ids))
    .orderBy("media_item_id")
    .orderBy("instant_ms")
    .execute();
  return Map.groupBy(rows, (row) => row.media_item_id);
}

/** The instants of the edits that took one action. */
function instantsOf(
  edits: readonly MediaBreakEditTable[],
  action: MediaBreakEditTable["action"],
): number[] {
  return edits
    .filter((edit) => edit.action === action)
    .map((edit) => edit.instant_ms);
}
