import type { BreakDetectionFacts, Silence } from "../contracts.js";
import {
  MOVIE_IGNORED_EDGE_MS,
  SHOW_IGNORED_EDGE_MS,
} from "../detection-thresholds.js";

/**
 * Orders silences from the most to the least likely real pause: deepest first,
 * then longest. Drops those wholly inside the ignored start or end, where a
 * break could never be trusted; one that reaches out of it stays, because its
 * break may fall outside.
 */
export function rankSilences(
  silences: readonly Silence[],
  { durationMs, isMovie }: Pick<BreakDetectionFacts, "durationMs" | "isMovie">,
): Silence[] {
  const edgeMs = isMovie ? MOVIE_IGNORED_EDGE_MS : SHOW_IGNORED_EDGE_MS;
  return silences
    .filter(
      ({ startMs, endMs }) => endMs > edgeMs && startMs < durationMs - edgeMs,
    )
    .sort((a, b) => b.deepMs - a.deepMs || lengthMs(b) - lengthMs(a));
}

/** How long a silence lasts. */
function lengthMs({ startMs, endMs }: Silence): number {
  return endMs - startMs;
}
