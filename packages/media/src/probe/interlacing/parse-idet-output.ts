import type { VideoFacts } from "../contracts.js";

const MULTI_FRAME_COUNTS =
  /Multi frame detection: TFF:\s*(\d+) BFF:\s*(\d+) Progressive:\s*(\d+) Undetermined:\s*(\d+)/g;

/** What one sample's frames showed. */
interface IdetVerdict {
  /** The field order most frames showed, or null when they gave no clear answer. */
  fieldOrder: VideoFacts["fieldOrder"];
  /** Whether any frame looked interlaced, even in a progressive sample. */
  sawInterlacing: boolean;
}

/**
 * Judges a sample from the counts FFmpeg's `idet` filter prints to stderr.
 * Undefined when `idet` printed no counts, so nothing was judged.
 */
export function parseIdetOutput(stderr: string): IdetVerdict | undefined {
  // FFmpeg may set the filter up twice and print zeros for the unused one, so
  // only the last line counts the sample.
  const counts = [...stderr.matchAll(MULTI_FRAME_COUNTS)].at(-1);
  if (counts === undefined) return undefined;

  const [topFirst, bottomFirst, progressive, undetermined] = counts
    .slice(1)
    .map(Number);
  const interlaced = topFirst + bottomFirst;
  const sawInterlacing = interlaced > 0;
  if (interlaced > progressive) {
    return { fieldOrder: "interlaced", sawInterlacing };
  }
  const total = interlaced + progressive + undetermined;
  const isProgressive = progressive > interlaced && undetermined * 2 < total;
  return { fieldOrder: isProgressive ? "progressive" : null, sawInterlacing };
}
