import type { BreakCandidate, Silence, TimeSpan } from "../contracts.js";
import { lengthMs, overlapMs } from "../time-spans.js";

/**
 * Makes one candidate of each black stretch: in the middle of the time that is
 * also silent, or of the black itself when no silence meets it. When several
 * silences do, the one sharing the most time with it is its pause.
 */
export function pairBlackWithSilence(
  black: readonly TimeSpan[],
  silences: readonly Silence[],
): BreakCandidate[] {
  return black.map((stretch) => {
    const [silence] = silences
      .filter((candidate) => overlapMs(stretch, candidate) > 0)
      .sort((a, b) => overlapMs(stretch, b) - overlapMs(stretch, a));
    const startMs = Math.max(stretch.startMs, silence?.startMs ?? 0);
    const endMs = Math.min(stretch.endMs, silence?.endMs ?? Infinity);
    return {
      instantMs: Math.round((startMs + endMs) / 2),
      blackMs: lengthMs(stretch),
      silenceMs: silence === undefined ? null : lengthMs(silence),
    };
  });
}
