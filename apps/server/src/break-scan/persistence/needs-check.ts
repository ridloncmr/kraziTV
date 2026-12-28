import { isUnchanged, type FileState } from "@krazitv/media";

type FileStamp = FileState["stamp"];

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

/**
 * Whether kraziTV should check a file unasked, chapter marks aside. One whose
 * check failed is left alone until it changes.
 */
export function needsCheck(row: {
  /** Null, like the checked state, for an item with no scan row. */
  state: "unchecked" | "checked" | "failed" | null;
  checked_file_size: number | null;
  checked_file_modified_at: number | null;
  probed_file_size: number | null;
  probed_file_modified_at: number | null;
}): boolean {
  if (row.state === null || row.state === "unchecked") return true;
  return !isCheckCurrent(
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
