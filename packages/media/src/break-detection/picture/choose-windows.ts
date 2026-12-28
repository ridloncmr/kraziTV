import type { Silence, TimeSpan } from "../contracts.js";
import {
  DEEPEST_SILENCES,
  PICTURE_MARGIN_MS,
} from "../detection-thresholds.js";
import { mergeSpans } from "../time-spans.js";

/**
 * Splits ranked silences into the rounds the picture is checked in; a later
 * round runs only when the earlier one found too little. A show's real pauses
 * are nearly always among its deepest silences. A movie's are not, so all of
 * its silences go in one round.
 */
export function checkRounds(
  ranked: readonly Silence[],
  isMovie: boolean,
): Silence[][] {
  const rounds = isMovie
    ? [ranked.slice()]
    : [ranked.slice(0, DEEPEST_SILENCES), ranked.slice(DEEPEST_SILENCES)];
  return rounds.filter((round) => round.length > 0);
}

/** The stretches of picture to decode around silences, none decoded twice. */
export function pictureWindows(silences: readonly TimeSpan[]): TimeSpan[] {
  return mergeSpans(
    silences.map(({ startMs, endMs }) => ({
      startMs: Math.max(0, startMs - PICTURE_MARGIN_MS),
      endMs: endMs + PICTURE_MARGIN_MS,
    })),
  );
}
