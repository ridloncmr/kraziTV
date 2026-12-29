import { isUnchanged, type ClipType, type FileState } from "@krazitv/media";

import { FILE_CHANGED_REASON } from "../file-check/failure-reasons.js";

type FileStamp = FileState["stamp"];

/** How often a file is checked before it is left alone: once, and one retry. */
export const MAX_TRIES = 2;
/** How long a failed file waits for its retry, in case the cause passes. */
export const RETRY_DELAY_MS = 60 * 60_000;

/**
 * Whether a check made of a file in one state still speaks for the file the
 * catalog holds. A catalog that knows no state proves no change. But a check
 * that could read none, which decoded nothing, is due again once the catalog
 * knows one: nothing would ever notice that the file had changed since.
 */
export function isCheckCurrent(
  checked: FileStamp,
  cataloged: FileStamp,
): boolean {
  return !isKnownStamp(cataloged) || isUnchanged(checked, cataloged);
}

/** Whether both a size and a time were read, so a later change can be noticed. */
export function isKnownStamp(stamp: FileStamp): boolean {
  return stamp.fileSize !== null && stamp.fileModifiedAt !== null;
}

/** What the last check of an item left, as `CheckRow` names it. */
export const CHECK_COLUMNS = [
  "scans.state",
  "scans.tries",
  "scans.finished_at",
  "scans.probed_file_size as checked_file_size",
  "scans.probed_file_modified_at as checked_file_modified_at",
] as const;

/** The columns that tell whether a check of an item is due. */
export interface CheckRow {
  /** Null, like the rest of the scan row, for an item with none. */
  state: "unchecked" | "checked" | "failed" | null;
  tries: number | null;
  finished_at: number | null;
  checked_file_size: number | null;
  checked_file_modified_at: number | null;
  probed_file_size: number | null;
  probed_file_modified_at: number | null;
}

/** What decides, beside `CheckRow`, whether a request's file is waiting. */
export interface RequestRow extends CheckRow {
  includes_chapter_marks: number;
  effective_clip_type: ClipType;
}

/**
 * Whether a stored request has its file waiting for a check by `now`. One is
 * over while its file is no show, and once the file has failed every try. One
 * that does not include files whose own marks are enough is over once they are.
 * Each stays stored until its turn all the same. A file that failed once waits only from when its retry is due, even if
 * a pause then holds it up. Either one waits at once if it has changed since it
 * failed. Everything that says what is waiting uses this.
 */
export function isRequestWaiting(
  row: RequestRow,
  usesChapterMarks: boolean,
  now: number,
): boolean {
  if (row.effective_clip_type !== "show") return false;
  if (usesChapterMarks && row.includes_chapter_marks === 0) return false;
  return row.state !== "failed" || needsCheck(row, now);
}

/**
 * Whether kraziTV should check a file unasked, chapter marks aside. One whose
 * check failed gets its one retry a while later, and is then left alone until
 * it changes.
 */
export function needsCheck(row: CheckRow, now: number): boolean {
  if (row.state === null || row.state === "unchecked") return true;
  const isRetryDue =
    row.state === "failed" &&
    (row.tries ?? 0) < MAX_TRIES &&
    (row.finished_at ?? 0) + RETRY_DELAY_MS <= now;
  if (isRetryDue) return true;
  return !isLastCheckCurrent(row);
}

/**
 * Whether a file could not be checked and needs the owner to know: every try
 * failed, or it was replaced on the disk since the last media scan. The second
 * counts no try, so it never fails for good. It is looked at again every hour,
 * but only a media scan or the old file's return can end it. Either is over once
 * the catalog has another version of the file.
 */
export function isGivenUp(
  row: CheckRow & { failure_reason: string | null },
): boolean {
  if (row.state !== "failed") return false;
  return row.failure_reason === FILE_CHANGED_REASON
    ? isLastCheckCurrent(row)
    : !needsCheck(row, Infinity);
}

/**
 * Whether a file failed once and has its retry coming, which is not due before
 * an hour has passed. One replaced on the disk has not failed: `isGivenUp` tells.
 */
export function hasRetryComing(
  row: CheckRow & { failure_reason: string | null },
): boolean {
  return row.state === "failed" && !isGivenUp(row) && isLastCheckCurrent(row);
}

/**
 * Why the last check of an item failed, or null when it did not. A failure says
 * nothing of a version cataloged since, and one replaced on the disk is
 * replaced no longer once a media scan has read the new file.
 */
export function currentFailure(
  row: CheckRow & { failure_reason: string | null },
): string | null {
  return isLastCheckCurrent(row) ? row.failure_reason : null;
}

/** Whether the last check of an item was of the file the catalog holds. */
function isLastCheckCurrent(row: CheckRow): boolean {
  return isCheckCurrent(
    {
      fileSize: row.checked_file_size,
      fileModifiedAt: row.checked_file_modified_at,
    },
    {
      fileSize: row.probed_file_size,
      fileModifiedAt: row.probed_file_modified_at,
    },
  );
}
