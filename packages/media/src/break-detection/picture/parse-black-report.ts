import type { TimeSpan } from "../contracts.js";

const BLACK =
  /^\[blackdetect @ \w+\] black_start:([\d.]+) black_end:([\d.]+) black_duration:/;

/** Whether a line reports black, so a caller can drop the rest as it arrives. */
export function isBlackReportLine(line: string): boolean {
  return BLACK.test(line);
}

/** Reads the black stretches `blackdetect` printed, in the order it found them. */
export function parseBlackReport(lines: readonly string[]): TimeSpan[] {
  return lines.flatMap((line) => {
    const [, start, end] = BLACK.exec(line) ?? [];
    return start === undefined || end === undefined
      ? []
      : [{ startMs: milliseconds(start), endMs: milliseconds(end) }];
  });
}

/** Rounds FFmpeg's printed seconds once. */
function milliseconds(seconds: string): number {
  return Math.round(Number(seconds) * 1_000);
}
