import type { BreakTrust } from "./contracts.js";

// Every number and verdict the accuracy test may tune, kept together so tuning
// is one edit.

/**
 * Raise this with every change to anything in this file, or to how a break
 * point is found or judged, so results from older rules can be told apart.
 */
export const BREAK_RULES_VERSION = 7;

/** Sound below this level counts as silence. */
export const SILENCE_DB = -45;
/** Shorter silences are the gaps between words, not pauses in the show. */
export const MIN_SILENCE_MS = 300;

/** Sound below this level counts as deep silence, which ranks a silence. */
export const DEEP_SILENCE_DB = -60;
/** Long enough that a slow sound wave crossing zero is not deep silence. */
export const MIN_DEEP_SILENCE_MS = 100;

// No break is trusted this close to either end, where titles and credits are.
export const SHOW_IGNORED_EDGE_MS = 3 * 60_000;
export const MOVIE_IGNORED_EDGE_MS = 15 * 60_000;

/**
 * How bright a dark part of the picture may be, from 0 to 1. FFmpeg's own 0.1
 * takes a dim room or a night sky for black.
 */
export const BLACK_LEVEL = 0.05;
/** How much of the picture must be dark for a frame to count as black. */
export const BLACK_PICTURE_SHARE = 0.98;
/** Shorter black is a flicker or a cut, not a pause. */
export const MIN_BLACK_MS = 100;
/** Keyframes say only roughly how long black lasts, so theirs must last longer. */
export const MIN_KEYFRAME_BLACK_MS = 500;

/** How far the picture is decoded on each side of a silence. */
export const PICTURE_MARGIN_MS = 1_500;
/** A show's real pauses are its deepest silences, so these are checked first. */
export const DEEPEST_SILENCES = 10;
/**
 * A show with this many black ones among its deepest is not checked further, to
 * save time. Black of any length counts, so two too short to trust can end the
 * check with nothing trusted.
 */
export const ENOUGH_BLACK_SILENCES = 2;

/** Evidence and chapter marks this close together describe the same pause. */
export const NEAR_MS = 3_000;
/** Of two trusted points this close together, only the better one is kept. */
export const CROWDED_MS = 60_000;
/**
 * Black at least this long counts as long. In the accuracy test, shorter black
 * was mostly someone walking past the camera, or a movie's change of scene.
 */
export const LONG_BLACK_MS = 500;

/**
 * How much the gaps between chapter marks may differ and still count as even.
 * Tools that write a mark every few minutes move it to a nearby
 * keyframe. That leaves gaps 2 seconds apart, give or take a frame.
 */
export const EVEN_GAP_TOLERANCE_MS = 2_100;
/** Fewer marks have at most one gap, which cannot show a pattern. */
export const MIN_EVEN_MARKS = 3;
/**
 * Where some gaps differ, at least this many alike ones, and more than half of
 * all, still make the marks even. Two gaps can be alike by chance.
 */
export const MIN_ALIKE_GAPS = 3;
/**
 * Those alike gaps must also cover this share of the time from the first mark
 * to the last. A file that marks both ends of each pause has many short alike
 * gaps, but they cover almost none of it.
 */
export const MIN_ALIKE_TIME_SHARE = 1 / 3;
/**
 * A file this long needs two usable marks to be skipped, because its only one
 * is often just the end of the opening titles.
 */
export const LONG_FILE_MS = 30 * 60_000;

/** What the evidence at one instant is worth, before crowding is settled. */
export const VERDICTS = {
  chapterWithBlackOrSilence: { show: "trusted", movie: "trusted" },
  chapterAlone: { show: "trusted", movie: "trusted" },
  longBlackWithSilence: { show: "trusted", movie: "trusted" },
  shortBlackWithSilence: { show: "possible", movie: "possible" },
  blackAlone: { show: "possible", movie: "possible" },
  silenceAlone: { show: "dropped", movie: "dropped" },
} as const satisfies Record<
  string,
  Record<"show" | "movie", BreakTrust | "dropped">
>;
