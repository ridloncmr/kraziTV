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
 * together while none of its kind has finished. Once fewer files are left than
 * are checked at once, no more than those can run beside each other.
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
  const workMs = left.reduce(
    (sum, { durationMs, isMovie }) =>
      sum + durationMs * (isMovie ? moviePace : showPace),
    0,
  );
  return Math.round(workMs / Math.min(maxRunning, left.length));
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
