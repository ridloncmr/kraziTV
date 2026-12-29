/**
 * How far ahead of a boundary the next FFmpeg process starts (ADR 0016): the
 * spike measured about 1.7 s to usable output, so this leaves a margin while
 * holding only a little over a second of output. Nothing shorter than this may
 * air in a break, since the item after it could not be ready in time (ADR 0025).
 */
export const PREPARE_LEAD_MS = 3_000;
