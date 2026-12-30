import { CLIP_TYPE_LABELS } from "../clip-types/clip-type-label.js";
import type { ClipType } from "../http/contracts/media.js";

// The two empty results that mean nothing exists to pick yet, rather than
// nothing matching, so the next step is in Media Library.
export const NO_COLLECTIONS_YET = "There are no collections yet.";
export const NO_MEDIA_YET = "The catalog has no media yet.";

/**
 * Says why no collection is listed. While the picker is narrowed to one type
 * this names the type and the way out, since the owner did not choose it.
 */
export function noCollectionsWords({
  total,
  isSearched,
  onlyType,
}: {
  /** How many collections there are, whatever they hold. */
  total: number;
  /** Whether a name or a collection type narrows the list. */
  isSearched: boolean;
  onlyType: ClipType | undefined;
}): string {
  if (onlyType && total > 0) {
    const label = CLIP_TYPE_LABELS[onlyType];
    return isSearched
      ? `No collection with a file marked ${label} matches that search. Clear the box above to search them all.`
      : `No collection has a file marked ${label} yet. Clear the box above to see them all.`;
  }
  return isSearched ? "No collection matches that search." : NO_COLLECTIONS_YET;
}

/** The same for files, which the Filter dialog can narrow too. */
export function noItemsWords({
  isSearched,
  filtersInUse,
  onlyType,
}: {
  isSearched: boolean;
  /** How many filters narrow the files, the one type included. */
  filtersInUse: number;
  onlyType: ClipType | undefined;
}): string {
  if (onlyType) {
    const label = CLIP_TYPE_LABELS[onlyType];
    if (isSearched) {
      return `No file marked ${label} matches that search. Clear the box above to search them all.`;
    }
    return filtersInUse > 1
      ? `No file marked ${label} matches these filters. Clear the box above to try every type.`
      : `No file is marked ${label} yet. Clear the box above to see them all.`;
  }
  if (isSearched) return "No media matches that search.";
  return filtersInUse > 0 ? "No media matches these filters." : NO_MEDIA_YET;
}
