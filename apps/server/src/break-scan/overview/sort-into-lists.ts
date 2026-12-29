import type { FileList, FileReport, LibrarySurvey } from "./contracts.js";

/** The files of each list in the order it shows them. */
interface SortedFiles extends Record<FileList, FileReport[]> {
  /**
   * What no list holds, in the library's order: files using their chapter
   * marks, ones nobody wants checked, and ones waiting for the hour before
   * their retry.
   */
  unlisted: FileReport[];
}

/**
 * Puts each file in the one list that says what is happening to it now: being
 * checked, then waiting, then given up on, then checked. One checked before that
 * the owner asked about again is therefore waiting. Whether a requested file is
 * waiting was decided by `isRequestWaiting`, and one kraziTV chose waits while
 * it is still due a check that its own marks do not make needless.
 */
export function sortIntoLists(
  { files, requestedIds, leftIds }: LibrarySurvey,
  runningIds: Iterable<string>,
): SortedFiles {
  const placed = new Set<string>();
  /** Takes the wanted ones of these files that no earlier list has. */
  const take = (
    ids: Iterable<string>,
    isWanted: (file: FileReport) => boolean,
  ) => {
    const taken: FileReport[] = [];
    for (const id of ids) {
      const file = files.get(id);
      if (file === undefined || placed.has(id) || !isWanted(file)) continue;
      placed.add(id);
      taken.push(file);
    }
    return taken;
  };
  return {
    checking: take(runningIds, () => true),
    up_next: [
      ...take(requestedIds, (file) => file.isRequested),
      ...take(leftIds, (file) => file.isDue && !file.usesChapterMarks),
    ],
    failed: take(files.keys(), (file) => file.isGivenUp).sort(newestFirst),
    checked: take(files.keys(), (file) => file.isChecked).sort(newestFirst),
    unlisted: take(files.keys(), () => true),
  };
}

/** Puts what finished last first; files that tie keep the library's order. */
export function newestFirst(a: FileReport, b: FileReport): number {
  return (b.finishedAt ?? 0) - (a.finishedAt ?? 0);
}
