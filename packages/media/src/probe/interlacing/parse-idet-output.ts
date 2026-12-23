import type { VideoFacts } from "../contracts.js";

const MULTI_FRAME_COUNTS =
  /Multi frame detection: TFF:\s*(\d+) BFF:\s*(\d+) Progressive:\s*(\d+) Undetermined:\s*(\d+)/g;

/**
 * Judges a sample from the counts FFmpeg's `idet` filter prints to stderr: the
 * field order most frames showed, or null when the picture gave no clear
 * answer. Undefined when `idet` printed no counts, so nothing was judged.
 */
export function parseIdetOutput(
  stderr: string,
): VideoFacts["fieldOrder"] | undefined {
  // FFmpeg may set the filter up twice and print zeros for the unused one, so
  // only the last line counts the sample.
  const counts = [...stderr.matchAll(MULTI_FRAME_COUNTS)].at(-1);
  if (counts === undefined) return undefined;

  const [topFirst, bottomFirst, progressive, undetermined] = counts
    .slice(1)
    .map(Number);
  const interlaced = topFirst + bottomFirst;
  if (interlaced > progressive) return "interlaced";
  const total = interlaced + progressive + undetermined;
  return progressive > interlaced && undetermined * 2 < total
    ? "progressive"
    : null;
}
