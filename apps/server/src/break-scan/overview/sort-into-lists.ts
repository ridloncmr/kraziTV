import type { BreakScanProgress } from "../contracts.js";
import type {
  FileList,
  FileReport,
  LibrarySurvey,
  WaitingCounts,
} from "./contracts.js";

/** The files of each list in the order it shows them. */
export interface SortedFiles extends Record<FileList, FileReport[]> {
  /**
   * What no list holds, in the library's order: files using their chapter
   * marks, ones nobody wants checked, and ones waiting for something other than
   * their turn.
   */
  unlisted: FileReport[];
  waiting: WaitingCounts;
  /**
   * How many shows of channels with commercials no check has succeeded on, that
   * one would still be made of and can reach: a retry to come counts too.
   */
  uncheckedShowCount: number;
  /**
   * Every file with a check that succeeded, newest first, in whichever list it
   * is: one to be checked again still tells how long a check takes.
   */
  finished: (FileReport & { tookMs: number })[];
}

/**
 * Puts each file in the one list that says what is happening to it now: being
 * checked, then waiting, then given up on, then checked. One checked before that
 * the owner asked about again is therefore waiting. Whether a requested file is
 * waiting was decided by `isRequestWaiting`, and one kraziTV chose waits while
 * it is still due a check that its own marks do not make needless. One that
 * uses its marks has breaks, so it is never one that could not be checked. The
 * checks pass over files they cannot reach, which are therefore not waiting for
 * their turn but only counted.
 */
export function sortIntoLists(
  { files, requestedIds, showIds }: LibrarySurvey,
  /** What kraziTV chose itself, in the order the checks take it in. */
  leftIds: readonly string[],
  {
    running,
    missingIds,
    unreadableRootIds,
  }: Pick<BreakScanProgress, "running" | "missingIds" | "unreadableRootIds">,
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
  const isReachable = (file: FileReport) =>
    !missingIds.has(file.mediaItemId) &&
    !unreadableRootIds.includes(file.mediaRootId);
  const isLeft = (file: FileReport) => file.isDue && !file.usesChapterMarks;

  const checking = take(running.keys(), () => true);
  const up_next = [
    ...take(requestedIds, (file) => file.isRequested && isReachable(file)),
    ...take(leftIds, (file) => isLeft(file) && isReachable(file)),
  ];
  const waiting = { forRetry: 0, forFile: 0 };
  for (const id of new Set([...requestedIds, ...showIds])) {
    const file = files.get(id);
    if (file === undefined || placed.has(id)) continue;
    const isDue = file.isRequested || (showIds.has(id) && isLeft(file));
    if (isDue && !isReachable(file)) waiting.forFile += 1;
    else if (file.hasRetryComing) waiting.forRetry += 1;
  }
  return {
    checking,
    up_next,
    failed: take(
      files.keys(),
      (file) => file.isGivenUp && !file.usesChapterMarks,
    ).sort(newestFirst),
    checked: take(files.keys(), (file) => file.isChecked).sort(newestFirst),
    unlisted: take(files.keys(), () => true),
    waiting,
    uncheckedShowCount: [...showIds].filter((id) => {
      const file = files.get(id);
      return (
        file !== undefined &&
        !file.isChecked &&
        !file.usesChapterMarks &&
        (file.isDue || file.hasRetryComing) &&
        isReachable(file)
      );
    }).length,
    finished: [...files.values()].filter(hasTaken).sort(newestFirst),
  };
}

/** Whether it is known how long a check of the file took. */
function hasTaken(file: FileReport): file is FileReport & { tookMs: number } {
  return file.tookMs !== null;
}

/** Puts what finished last first; files that tie keep the library's order. */
export function newestFirst(a: FileReport, b: FileReport): number {
  return (b.finishedAt ?? 0) - (a.finishedAt ?? 0);
}
