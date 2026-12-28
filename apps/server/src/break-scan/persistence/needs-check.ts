import { isUnchanged, type FileState } from "@krazitv/media";

type FileStamp = FileState["stamp"];

/**
 * Whether a check made of a file in one state still speaks for the file the
 * catalog holds. A catalog that knows no state proves no change. But one that
 * knows it cannot vouch for a check made before it did: nothing would ever
 * notice that the file had changed since.
 */
export function isCheckCurrent(
  checked: FileStamp,
  cataloged: FileStamp,
): boolean {
  const isKnown =
    cataloged.fileSize !== null && cataloged.fileModifiedAt !== null;
  return !isKnown || isUnchanged(checked, cataloged);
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
