import { editBreakPoints } from "@krazitv/media";
import type { Kysely } from "kysely";

import { toSqliteBoolean } from "../../database/columns/sqlite-boolean.js";
import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaBreakEditTable } from "../../database/schema/media-break-edit-table.js";
import type { MediaBreakScanTable } from "../../database/schema/media-break-scan-table.js";
import { parameterChunks } from "../../database/writes/parameter-chunks.js";
import type { BreakEdit, BreakEditResult } from "../contracts.js";
import { findPointEvidence } from "./read-item-breaks.js";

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
    await deleteEdits(trx, mediaItemId);
    await updateScan(trx, mediaItemId, {
      no_breaks: toSqliteBoolean(false),
      edited_file_size: null,
      edited_file_modified_at: null,
    });
    return { kind: "edited" };
  }

  if (edit.kind !== "remove") {
    if (durationMs === null) return { kind: "unavailable" };
    const instantMs = edit.kind === "move" ? edit.toMs : edit.instantMs;
    // The file has no picture left to show at its exact end.
    if (instantMs >= durationMs) return { kind: "past_end", durationMs };
  }
  // The old place is not bounded: a file replaced by a shorter one may have
  // points past its end.
  const { evidence, facts } = await findPointEvidence(trx, mediaItemId);
  await replaceEdits(trx, mediaItemId, editBreakPoints(evidence, facts, edit));
  await updateScan(trx, mediaItemId, editedFile);
  return { kind: "edited" };
}

/** Swaps the owner's break points for how one edit left them. */
async function replaceEdits(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
  { addedMs, removedMs }: ReturnType<typeof editBreakPoints>,
): Promise<void> {
  await deleteEdits(trx, mediaItemId);
  const row =
    (action: MediaBreakEditTable["action"]) => (instantMs: number) => ({
      media_item_id: mediaItemId,
      instant_ms: instantMs,
      action,
    });
  const rows = [...addedMs.map(row("added")), ...removedMs.map(row("removed"))];
  for (const chunk of parameterChunks(rows)) {
    await trx.insertInto("media_break_edits").values(chunk).execute();
  }
}

/** Forgets every break point the owner added or removed. */
async function deleteEdits(
  trx: Kysely<DatabaseSchema>,
  mediaItemId: string,
): Promise<void> {
  await trx
    .deleteFrom("media_break_edits")
    .where("media_item_id", "=", mediaItemId)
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
