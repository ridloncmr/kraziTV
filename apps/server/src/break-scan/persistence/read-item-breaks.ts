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
import {
  CHECK_COLUMNS,
  currentFailure,
  isCheckCurrent,
  isRequestWaiting,
} from "./needs-check.js";

/** Stands for the time where nothing counted depends on it. */
const ANY_TIME = 0;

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
  const rows = await db
    .transaction()
    .execute((trx) => findRows(trx, mediaItemIds));
  // Outside the transaction, which every other query waits for.
  return describeItems(rows, now);
}

/**
 * Reads them inside the caller's transaction, for generation, which decides
 * breaks from the same moment as everything else it reads. Whether a retry is
 * due is not worked out, so `isRequested` means nothing here.
 */
export async function readItemBreaksWithin(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<Map<string, StoredItemBreaks>> {
  return describeItems(await findRows(trx, mediaItemIds), ANY_TIME);
}

/** All that is stored about some items' breaks, and one item's own row of it. */
type ItemRows = Awaited<ReturnType<typeof findRows>>;
type ItemRow = ItemRows["items"][number];

/** Reads all that is stored about the items' breaks. */
async function findRows(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
) {
  return {
    items: await findItems(trx, mediaItemIds),
    candidates: await findCandidates(trx, mediaItemIds),
    chapters: await findChaptersByItem(trx, mediaItemIds),
    edits: await findEdits(trx, mediaItemIds),
  };
}

/** Reads the evidence that counts for one cataloged item, for an edit of it. */
export async function findPointEvidence(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
) {
  const rows = await findRows(trx, [mediaItemId]);
  const [item] = rows.items;
  if (item === undefined) throw new Error("The edited item is not cataloged.");
  return weighEvidence(item, rows);
}

/**
 * Picks the evidence that counts for one item now. Shared by the list and the
 * edits, so an edit never weighs a break the owner is not shown.
 */
function weighEvidence(
  item: ItemRow,
  { candidates, chapters, edits }: Omit<ItemRows, "items">,
) {
  const marks = chapters.get(item.id) ?? [];
  const own = edits.get(item.id) ?? [];
  const facts = {
    // One never probed has no known length, so none of its marks count.
    durationMs: item.duration_ms ?? 0,
    isMovie: item.content_type === "movie",
  };
  const isChecked =
    item.rules_version !== null &&
    isCheckCurrent(
      {
        fileSize: item.checked_file_size,
        fileModifiedAt: item.checked_file_modified_at,
      },
      {
        fileSize: item.probed_file_size,
        fileModifiedAt: item.probed_file_modified_at,
      },
    );
  const usesChapterMarks = !isChecked && hasEnoughChapterMarks(marks, facts);
  const evidence = {
    // Its marks replace what was found in an earlier version of the file,
    // which no unasked check would ever clear.
    candidates: usesChapterMarks ? [] : (candidates.get(item.id) ?? []),
    chapters: marks,
    edits: {
      addedMs: instantsOf(own, "added"),
      removedMs: instantsOf(own, "removed"),
      noBreaks: fromNullableSqliteBoolean(item.no_breaks) ?? false,
    },
  };
  return { facts, isChecked, usesChapterMarks, evidence };
}

/** Works out each item's breaks from what is stored, as `readItemBreaks` says. */
function describeItems(
  { items, ...rows }: ItemRows,
  now: number,
): Map<string, StoredItemBreaks> {
  return new Map(
    items.map((item) => {
      const { facts, isChecked, usesChapterMarks, evidence } = weighEvidence(
        item,
        rows,
      );
      const { noBreaks } = evidence.edits;
      const hasEdits = rows.edits.has(item.id);
      const stored = {
        mediaRootId: item.media_root_id,
        isAvailable: item.status === "available",
        state: item.state ?? "unchecked",
        finishedAt: item.finished_at,
        failureReason: currentFailure(item),
        noBreaks,
        durationMs: item.duration_ms,
        isEdited: noBreaks || hasEdits,
        // A file kept whole has no break point that could have moved.
        isFileChanged:
          !noBreaks &&
          hasEdits &&
          hasChanged(
            {
              fileSize: item.edited_file_size,
              fileModifiedAt: item.edited_file_modified_at,
            },
            {
              fileSize: item.probed_file_size,
              fileModifiedAt: item.probed_file_modified_at,
            },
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
  return summarize(await readItemBreaks(db, mediaItemIds, ANY_TIME));
}

/**
 * Counts them inside the caller's transaction, for a write that depends on them:
 * no check, scan or edit can then come between the two.
 */
export async function summarizeBreaksWithin(
  trx: Kysely<DatabaseSchema>,
  mediaItemIds: readonly string[],
): Promise<Map<string, BreakSummary>> {
  return summarize(await readItemBreaksWithin(trx, mediaItemIds));
}

/** Keeps of each item's breaks what a list or filter needs. */
function summarize(
  items: ReadonlyMap<string, StoredItemBreaks>,
): Map<string, BreakSummary> {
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
        "items.media_root_id",
        "items.status",
        "items.duration_ms",
        "items.probed_file_size",
        "items.probed_file_modified_at",
        "items.effective_clip_type",
        "content.content_type",
        ...CHECK_COLUMNS,
        "scans.failure_reason",
        "scans.rules_version",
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
