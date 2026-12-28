import type { BreakDetectionFacts, Silence } from "../contracts.js";
import { reachesPastIgnoredEdges } from "../ignored-edges.js";
import { lengthMs } from "../time-spans.js";

/**
 * Orders silences from the most to the least likely real pause: deepest first,
 * then longest. Drops those wholly inside the ignored start or end.
 */
export function rankSilences(
  silences: readonly Silence[],
  facts: Pick<BreakDetectionFacts, "durationMs" | "isMovie">,
): Silence[] {
  return silences
    .filter((silence) => reachesPastIgnoredEdges(silence, facts))
    .sort((a, b) => b.deepMs - a.deepMs || lengthMs(b) - lengthMs(a));
}
