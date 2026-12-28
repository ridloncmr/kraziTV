import { PROMO_LENGTH_MS } from "./contracts.js";

/** An excerpt starts no earlier than this, past the opening titles. */
const EARLIEST_SHARE = 0.1;

/** An excerpt ends by this, so a promo never gives an ending away. */
const LATEST_SHARE = 0.4;

/** Where an excerpt starts when no break point can place it. */
const DEFAULT_SHARE = 0.25;

/**
 * How far past a break point an excerpt starts. A point is the middle of a
 * moment of black, so starting on it would open the promo on a black screen.
 */
const AFTER_BREAK_POINT_MS = 1000;

/**
 * Where in a file a promo's excerpt starts: just after the first trusted break
 * point that leaves the whole excerpt within range, because a scene opens
 * there, or else a quarter of the way in. The file must be long enough for a
 * promo, or the excerpt could end past the range.
 */
export function excerptStart(
  durationMs: number,
  breakPointOffsetsMs: readonly number[],
): number {
  const latestStartMs = durationMs * LATEST_SHARE - PROMO_LENGTH_MS;
  const usable = breakPointOffsetsMs.filter(
    (offsetMs) =>
      offsetMs >= durationMs * EARLIEST_SHARE &&
      offsetMs + AFTER_BREAK_POINT_MS <= latestStartMs,
  );
  return usable.length > 0
    ? Math.min(...usable) + AFTER_BREAK_POINT_MS
    : Math.floor(durationMs * DEFAULT_SHARE);
}
