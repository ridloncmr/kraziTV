/**
 * The longest delay a timer keeps, about 24.8 days. Node runs one set for longer
 * at once, so a delay that may be longer is cut to this and its end checked again.
 */
export const LONGEST_TIMER_MS = 2 ** 31 - 1;
