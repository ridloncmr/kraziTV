import type {
  AdAmount,
  BreakPoint,
  BreakSettings,
  ClockAlignment,
  UpcomingProgram,
} from "./contracts.js";

const MINUTE_MS = 60_000;

/** The least, preferred, and most ad time for some length of program. */
export interface AdRange {
  least: number;
  preferred: number;
  most: number;
}

/** Ad milliseconds per hour of program for each amount the owner can choose. */
export const ADS_PER_HOUR_MS: Readonly<Record<AdAmount, number>> = {
  light: 4 * MINUTE_MS,
  normal: 10 * MINUTE_MS,
  heavy: 16 * MINUTE_MS,
};

/** Ad milliseconds per hour of show that lining up with the clock may use. */
export const CLOCK_ADS_PER_HOUR_MS: Readonly<
  Record<Exclude<ClockAlignment, "never">, AdRange>
> = {
  every_couple_of_hours: {
    least: 1 * MINUTE_MS,
    preferred: 5 * MINUTE_MS,
    most: 10 * MINUTE_MS,
  },
  every_show: {
    least: 0,
    preferred: 10 * MINUTE_MS,
    most: 25 * MINUTE_MS,
  },
};

/** How much of a movie's own amount may be added or dropped to end it on time. */
export const MOVIE_FLEX = 0.25;

/** How far ahead a landing may be, unless one program alone runs longer. */
export const LOOK_AHEAD_MS = 180 * MINUTE_MS;

/** How far from the half hour a program may start and still be on time. */
export const ON_TIME_MS = 30_000;

/**
 * The most the catch-up block may last. A program that ends just too late to be
 * on time still starts the next one within `ON_TIME_MS` of the half hour.
 */
export const MOST_CATCH_UP_MS = 29 * MINUTE_MS;

/** How far apart two breaks inside a program must be. */
export const LEAST_BETWEEN_BREAKS_MS = {
  show: 5 * MINUTE_MS,
  movie: 15 * MINUTE_MS,
};

/**
 * How much nearer to even spacing a point must be to beat one with better
 * evidence a step up. A minute is a fifth of the least time between breaks,
 * so nobody notices the uneven spacing, but a cut mid-sentence is noticed.
 */
const ABOUT_AS_CLOSE_MS = MINUTE_MS;

/**
 * How far from even spacing each kind of evidence counts as being on top of
 * the real distance. The owner's edits win, so theirs counts nothing.
 */
export const EVIDENCE_DISTANCE_MS: Readonly<
  Record<BreakPoint["evidence"], number>
> = {
  owner: 0,
  black_or_silence: ABOUT_AS_CLOSE_MS,
  chapter_mark: 2 * ABOUT_AS_CLOSE_MS,
};

/** How many times the longest break one inside may grow with too few points. */
export const MOST_BREAK_GROWTH = 2;

/** The most ad time between two programs once a movie's own amount is split. */
export const MOST_BESIDE_MOVIE_MS = 5 * MINUTE_MS;

const HOUR_MS = 60 * MINUTE_MS;

/** Whether this is a movie whose ads the owner wants kept out of it. */
export function airsOnlyAround(
  { isMovie }: UpcomingProgram,
  { movieBreaks }: BreakSettings,
): boolean {
  return isMovie && movieBreaks === "before_and_after_only";
}

/**
 * The ad time a program puts in the break before it: half a movie's own amount
 * on `before_and_after_only`, and otherwise nothing. It ignores what the clock
 * later moves the other half by, because it airs before that is decided.
 */
export function adTimeBefore(
  program: UpcomingProgram | undefined,
  settings: BreakSettings,
): number {
  if (program === undefined || !airsOnlyAround(program, settings)) return 0;
  const hours = program.durationMs / HOUR_MS;
  const half = (ADS_PER_HOUR_MS[settings.adsInMovies] * hours) / 2;
  return Math.min(half, MOST_BESIDE_MOVIE_MS);
}
