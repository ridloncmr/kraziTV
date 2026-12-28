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
