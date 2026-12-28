import type { FileStamp } from "./contracts.js";

/** Whether a file still has the state it was read in; an unknown state never matches. */
export function isUnchanged(earlier: FileStamp, now: FileStamp): boolean {
  return areKnown(earlier, now) && areEqual(earlier, now);
}

/**
 * Whether two states prove a file changed; an unknown state proves nothing.
 * Not the opposite of `isUnchanged`: both are false when a state is unknown.
 */
export function hasChanged(earlier: FileStamp, now: FileStamp): boolean {
  return areKnown(earlier, now) && !areEqual(earlier, now);
}

/** Whether every value was read, so the two states can be compared at all. */
function areKnown(...stamps: FileStamp[]): boolean {
  return stamps.every(
    ({ fileSize, fileModifiedAt }) =>
      fileSize !== null && fileModifiedAt !== null,
  );
}

/** Compares only size and modified time, which are all the catalog stores. */
function areEqual(earlier: FileStamp, now: FileStamp): boolean {
  return (
    earlier.fileSize === now.fileSize &&
    earlier.fileModifiedAt === now.fileModifiedAt
  );
}
