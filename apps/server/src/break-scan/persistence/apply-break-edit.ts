import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaBreakEditTable } from "../../database/schema/media-break-edit-table.js";
import type { MediaBreakScanTable } from "../../database/schema/media-break-scan-table.js";
import type { BreakEdit, BreakEditResult } from "../contracts.js";

/**
 * Stores one owner's edit, inside the caller's write transaction. A removal is
 * kept even where nothing is found today, so no later check can bring back a
 * break the owner took out.
 */
export async function applyBreakEdit(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  edit: BreakEdit,
): Promise<BreakEditResult> {
  const item = await trx
    .selectFrom("media_items")
    .select([
      "duration_ms",
      "probed_file_size as edited_file_size",
      "probed_file_modified_at as edited_file_modified_at",
    ])
    .where("id", "=", mediaItemId)
    .where("removed_at", "is", null)
    .executeTakeFirst();
  if (item === undefined) return { kind: "not_found" };
  const { duration_ms: durationMs, ...editedFile } = item;

  if (edit.kind === "keep_whole") {
    // Says nothing about where the points belong, so the file they were
    // checked against stays.
    await updateScan(trx, mediaItemId, {
      no_breaks: toSqliteBoolean(edit.keepWhole),
    });
    return { kind: "edited" };
  }
  if (edit.kind === "undo_all") {
    await trx
      .deleteFrom("media_break_edits")
      .where("media_item_id", "=", mediaItemId)
      .execute();
    await updateScan(trx, mediaItemId, {
      no_breaks: toSqliteBoolean(false),
      edited_file_size: null,
      edited_file_modified_at: null,
    });
    return { kind: "edited" };
  }

  const { removedMs, addedMs } = pointChanges(edit);
  if (addedMs !== undefined) {
    if (durationMs === null) return { kind: "unavailable" };
    // The file has no picture left to show at its exact end.
    if (addedMs >= durationMs) return { kind: "past_end", durationMs };
  }
  // Not bounded: a file replaced by a shorter one may have points past its end.
  if (removedMs !== undefined) {
    await settle(trx, mediaItemId, removedMs, "removed");
  }
  // Last, so a point moved to where it already was stays.
  if (addedMs !== undefined) await settle(trx, mediaItemId, addedMs, "added");
  await updateScan(trx, mediaItemId, editedFile);
  return { kind: "edited" };
}

/** Which instant an edit takes a break point from, and which it puts one at. */
function pointChanges(
  edit: Extract<BreakEdit, { kind: "add" | "move" | "remove" }>,
): { removedMs?: number; addedMs?: number } {
  switch (edit.kind) {
    case "add":
      return { addedMs: edit.instantMs };
    case "move":
      return { removedMs: edit.fromMs, addedMs: edit.toMs };
    case "remove":
      return { removedMs: edit.instantMs };
  }
}

/** Stores the owner's latest word on one instant, over any earlier one. */
async function settle(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  instantMs: number,
  action: MediaBreakEditTable["action"],
): Promise<void> {
  await trx
    .insertInto("media_break_edits")
    .values({ media_item_id: mediaItemId, instant_ms: instantMs, action })
    .onConflict((conflict) =>
      conflict.columns(["media_item_id", "instant_ms"]).doUpdateSet({ action }),
    )
    .execute();
}

/** Sets the owner's columns of an item's scan row, which one never checked lacks. */
async function updateScan(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  columns: Partial<
    Pick<
      MediaBreakScanTable,
      "edited_file_size" | "edited_file_modified_at"
    > & { no_breaks: number }
  >,
): Promise<void> {
  await trx
    .insertInto("media_break_scans")
    .values({ media_item_id: mediaItemId, state: "unchecked", ...columns })
    .onConflict((conflict) =>
      conflict.column("media_item_id").doUpdateSet(columns),
    )
    .execute();
}
