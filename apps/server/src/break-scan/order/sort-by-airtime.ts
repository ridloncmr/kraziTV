/** One file waiting to be checked, and when it next starts airing, if it does. */
export interface FileLeft {
  mediaItemId: string;
  nextAirsAt: number | null;
}

/**
 * Puts what airs soonest first. Files not scheduled come last, and files that
 * tie keep the order given.
 */
export function sortByAirtime(files: readonly FileLeft[]): FileLeft[] {
  return files.toSorted((a, b) => {
    if (a.nextAirsAt === b.nextAirsAt) return 0;
    return (a.nextAirsAt ?? Infinity) - (b.nextAirsAt ?? Infinity);
  });
}
