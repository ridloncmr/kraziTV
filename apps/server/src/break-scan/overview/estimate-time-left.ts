/** How many finished files it takes before anything can be said. */
const FEWEST_FINISHED = 10;
/** How many of the latest are gone by, so a machine that got busy is noticed. */
const MOST_FINISHED = 100;

interface FileLength {
  durationMs: number;
  isMovie: boolean;
}

/** One finished check, and how long it took. */
interface FinishedCheck extends FileLength {
  tookMs: number;
}

/**
 * Estimates how long checking these files will take, or null until enough files
 * have finished to tell. `finished` comes newest first. Shows and movies take a
 * different time for each minute of media, so each goes by its own, or by both
 * together while none of its kind has finished. The files share the places, but
 * one file cannot be split, so it never takes less than the longest does alone.
 * Counting in more files therefore never lowers the estimate.
 */
export function estimateTimeLeft(
  left: readonly FileLength[],
  finished: readonly FinishedCheck[],
  maxRunning: number,
): number | null {
  if (finished.length < FEWEST_FINISHED) return null;
  if (left.length === 0) return 0;
  const recent = finished.slice(0, MOST_FINISHED);
  const pace = paceOf(recent) ?? 0;
  const moviePace = paceOf(recent.filter(({ isMovie }) => isMovie)) ?? pace;
  const showPace = paceOf(recent.filter(({ isMovie }) => !isMovie)) ?? pace;
  let workMs = 0;
  let longestMs = 0;
  for (const { durationMs, isMovie } of left) {
    const checkMs = durationMs * (isMovie ? moviePace : showPace);
    workMs += checkMs;
    longestMs = Math.max(longestMs, checkMs);
  }
  return Math.round(Math.max(workMs / maxRunning, longestMs));
}

/** The time taken for each unit of media, or undefined without any media. */
function paceOf(checks: readonly FinishedCheck[]): number | undefined {
  let tookMs = 0;
  let durationMs = 0;
  for (const check of checks) {
    tookMs += check.tookMs;
    durationMs += check.durationMs;
  }
  return durationMs === 0 ? undefined : tookMs / durationMs;
}
