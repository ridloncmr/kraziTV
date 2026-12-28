import type { DecodeTools } from "../child-process/contracts.js";
import type {
  BreakCandidate,
  BreakDetectionFacts,
  Silence,
} from "./contracts.js";
import { findCandidates } from "./picture/find-candidates.js";
import { detectSilences } from "./sound/detect-silences.js";
import { lengthMs } from "./time-spans.js";

/** What one check of a file found, before any trust rule judges it. */
export interface BreakDetection {
  /** In file order. */
  candidates: BreakCandidate[];
  /** The whole file's integrated loudness, or null when no one figure is known. */
  loudnessLufs: number | null;
  /** Real time the check took, so the time left for other files can be judged. */
  tookMs: number;
}

/**
 * Looks through one file for places a break might go: its sound first, then the
 * picture where that is worth decoding. It returns evidence only, so callers
 * can store it and judge it again under later rules with `deriveBreakPoints`.
 * Undefined means `stop` was aborted, which says nothing about the file.
 * Rejects with a BreakDetectionError when the file could not be decoded.
 */
export async function detectBreaks(
  path: string,
  facts: BreakDetectionFacts,
  tools: DecodeTools,
  stop: AbortController,
): Promise<BreakDetection | undefined> {
  const startedAt = performance.now();
  const sound = await detectSilences(path, facts, tools, stop);
  if (sound === undefined) return undefined;
  const { silences, loudnessLufs } = sound;
  const found = await findCandidates(path, facts, silences, tools, stop);
  if (found === undefined) return undefined;

  return {
    candidates: [...found, ...silencesAlone(silences, found)].sort(
      (a, b) => a.instantMs - b.instantMs,
    ),
    loudnessLufs,
    tookMs: Math.round(performance.now() - startedAt),
  };
}

/**
 * Makes a candidate of each silence that `found` does not already describe,
 * even one whose picture was never decoded: none is a place for a break by
 * itself, but one near a chapter mark supports it. Of several silences under
 * one black stretch only the longest shared one is described, so the others
 * count here too, or a mark beside one would seem to have no silence.
 */
function silencesAlone(
  silences: readonly Silence[],
  found: readonly BreakCandidate[],
): BreakCandidate[] {
  return silences
    .filter(
      ({ startMs, endMs }) =>
        !found.some(
          ({ instantMs, silenceMs }) =>
            silenceMs !== null && instantMs >= startMs && instantMs <= endMs,
        ),
    )
    .map((silence) => ({
      instantMs: Math.round((silence.startMs + silence.endMs) / 2),
      blackMs: 0,
      silenceMs: lengthMs(silence),
    }));
}
