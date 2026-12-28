import type { ChapterMark } from "../../probe/contracts.js";
import type { BreakCandidate } from "../contracts.js";
import { NEAR_MS } from "../detection-thresholds.js";
import { isWithin } from "../time-spans.js";

/**
 * Leaves out the silences that no chapter mark could use, since an episode can
 * have hundreds and `deriveBreakPoints` drops them anyway. Pass every mark the
 * file has, and call it only once they have been read.
 */
export function dropLoneSilences(
  candidates: readonly BreakCandidate[],
  chapters: readonly ChapterMark[],
): BreakCandidate[] {
  return candidates.filter(
    ({ blackMs, instantMs }) =>
      blackMs > 0 ||
      chapters.some(({ startMs }) => isWithin(NEAR_MS, instantMs, startMs)),
  );
}
