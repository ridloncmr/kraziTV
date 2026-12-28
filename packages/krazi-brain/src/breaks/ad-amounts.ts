import type { AdAmount, ClockAlignment } from "./contracts.js";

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

/** How far apart two breaks inside a program must be. */
export const LEAST_BETWEEN_BREAKS_MS = {
  show: 5 * MINUTE_MS,
  movie: 15 * MINUTE_MS,
};

/**
 * How much nearer to even spacing a chapter mark alone must be to beat a point
 * with black or silence. A minute is a fifth of the least time between breaks,
 * so nobody notices the uneven spacing, but a cut mid-sentence is noticed.
 */
export const ABOUT_AS_CLOSE_MS = MINUTE_MS;

/** How many times the longest break one inside may grow with too few points. */
export const MOST_BREAK_GROWTH = 2;

/** The most ad time between two programs once a movie's own amount is split. */
export const MOST_BESIDE_MOVIE_MS = 5 * MINUTE_MS;
