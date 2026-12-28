// Every number the accuracy test may tune, kept together so tuning is one edit.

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
/** A show with this many black ones among its deepest needs no further check. */
export const ENOUGH_BLACK_SILENCES = 2;
