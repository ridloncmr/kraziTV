import type { BreakDetectionFacts, TimeSpan } from "./contracts.js";
import {
  MOVIE_IGNORED_EDGE_MS,
  SHOW_IGNORED_EDGE_MS,
} from "./detection-thresholds.js";

/**
 * Whether any of a stretch lies outside the ignored start and end, where a
 * break could never be trusted. One that only reaches out of them counts,
 * because its break may fall outside.
 */
export function reachesPastIgnoredEdges(
  { startMs, endMs }: TimeSpan,
  { durationMs, isMovie }: Pick<BreakDetectionFacts, "durationMs" | "isMovie">,
): boolean {
  const edgeMs = isMovie ? MOVIE_IGNORED_EDGE_MS : SHOW_IGNORED_EDGE_MS;
  return endMs > edgeMs && startMs < durationMs - edgeMs;
}

/** Whether an instant lies outside the ignored start and end, so it may be trusted. */
export function isPastIgnoredEdges(
  instantMs: number,
  facts: Pick<BreakDetectionFacts, "durationMs" | "isMovie">,
): boolean {
  return reachesPastIgnoredEdges(
    { startMs: instantMs, endMs: instantMs },
    facts,
  );
}
