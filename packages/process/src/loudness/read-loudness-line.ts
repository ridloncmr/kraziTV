const LOUDNESS = /^\s+I:\s+(\S+) LUFS$/;

/** What FFmpeg's `ebur128` reports when no sound was loud enough to measure. */
const UNMEASURED_LUFS = -70;

/**
 * Reads the integrated loudness, in LUFS, from one line FFmpeg logged: null when
 * no sound was loud enough to measure, and undefined when the line does not
 * give it. `ebur128` ends its report with one such line for each filter graph.
 */
export function readLoudnessLine(line: string): number | null | undefined {
  const loudness = LOUDNESS.exec(line)?.[1];
  if (loudness === undefined) return undefined;
  const lufs = Number(loudness);
  return lufs > UNMEASURED_LUFS ? lufs : null;
}
