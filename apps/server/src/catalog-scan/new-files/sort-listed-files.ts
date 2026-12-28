import type { DiscoveredMediaFile, FileState } from "@krazitv/media";

import type { CatalogedFiles } from "./cataloged-files.js";

/** How long a file must sit untouched before it counts as finished copying. */
const COPYING_WINDOW_MS = 15 * 60_000;

/** One listed file with the state it was in when listed. */
export interface ListedFile {
  file: DiscoveredMediaFile;
  state: FileState;
}

/** When a listing's states were read, in epoch milliseconds. */
interface ReadTimes {
  startedAt: number;
  endedAt: number;
}

/** A root's listing sorted against the catalog, each part in listing order. */
export interface SortedFiles {
  newFiles: DiscoveredMediaFile[];
  changedFiles: DiscoveredMediaFile[];
  /** Every other listed file's path key: it is still there, so never missing. */
  seenPathKeys: string[];
  /** Files left out only because they may still be copying. */
  recentCount: number;
}

/**
 * Sorts every listed file by spec 0013's **What counts** table. A file that
 * may still be copying is held back whatever it is, and counted only when it
 * would otherwise be new or changed.
 */
export function sortListedFiles(
  listed: readonly ListedFile[],
  catalog: CatalogedFiles,
  reads: ReadTimes,
): SortedFiles {
  const sorted: SortedFiles = {
    newFiles: [],
    changedFiles: [],
    seenPathKeys: [],
    recentCount: 0,
  };
  for (const { file, state } of listed) {
    const difference = compareWithCatalog(file.pathKey, state, catalog);
    const recent = mayBeCopying(state, reads);
    if (difference === "none" || recent) {
      sorted.seenPathKeys.push(file.pathKey);
      if (difference !== "none") sorted.recentCount += 1;
    } else if (difference === "new") {
      sorted.newFiles.push(file);
    } else {
      sorted.changedFiles.push(file);
    }
  }
  return sorted;
}

/**
 * Says how a file differs from the catalog, whatever its age. Missing is
 * checked before the stored state, so a file that is back counts as new even
 * when nothing was stored for it. An unknown state proves no change.
 */
function compareWithCatalog(
  pathKey: string,
  { stamp }: FileState,
  { cataloged, deleted }: CatalogedFiles,
): "new" | "changed" | "none" {
  if (deleted.has(pathKey)) return "none";
  const item = cataloged.get(pathKey);
  if (item === undefined || item.missing) return "new";
  if (item.fileSize === null || item.fileModifiedAt === null) return "none";
  if (stamp.fileSize === null || stamp.fileModifiedAt === null) return "none";
  return item.fileSize === stamp.fileSize &&
    item.fileModifiedAt === stamp.fileModifiedAt
    ? "none"
    : "changed";
}

/**
 * True when a file was written too recently to trust, or its state is
 * unknown. The window covers the whole time the reads took, because a file may
 * be written during them and its own read may hang. It reaches as far past
 * their end as before their start, so a network drive whose clock runs a little
 * fast is still covered while a file dated years ahead is not held back forever.
 */
function mayBeCopying(
  { stamp, changedAt }: FileState,
  { startedAt, endedAt }: ReadTimes,
): boolean {
  return [stamp.fileModifiedAt, changedAt].some(
    (time) =>
      time === null ||
      (time > startedAt - COPYING_WINDOW_MS &&
        time < endedAt + COPYING_WINDOW_MS),
  );
}
