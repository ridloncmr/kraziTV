import { extname } from "node:path";

import type { TimeSpan } from "../contracts.js";
import { lengthMs } from "../time-spans.js";

/**
 * How much earlier an MPEG-TS stretch starts decoding. FFmpeg seeks those files
 * to the next keyframe, not the one before, so the stretch's start, or all of
 * it, would be silently skipped. Keyframes further apart than this still can.
 */
const MPEG_TS_LEAD_MS = 12_000;

/**
 * Makes FFmpeg count a file's times from its start. Without it a seek in an
 * MPEG-TS file gives times that are off by the file's first timestamp.
 */
export const FILE_TIMES = ["-copyts", "-start_at_zero"];

/** What makes FFmpeg decode one stretch of a file under `FILE_TIMES`. */
interface StretchSeek {
  /** Options to put before the file's `-i`. */
  inputOptions: string[];
  /**
   * The options a `trim` or `atrim` filter needs to keep only the stretch, or
   * undefined when nothing outside it is decoded.
   */
  trim: string | undefined;
}

/** Decodes one stretch exactly, and as little else as its container allows. */
export function seekStretch(path: string, stretch: TimeSpan): StretchSeek {
  // Other containers seek exactly, and a lead would only slow them down.
  const isMpegTs = extname(path).toLowerCase() === ".ts";
  const decoded: TimeSpan = {
    startMs: Math.max(0, stretch.startMs - (isMpegTs ? MPEG_TS_LEAD_MS : 0)),
    endMs: stretch.endMs,
  };
  return {
    inputOptions: [
      ...["-ss", seconds(decoded.startMs)],
      ...["-t", seconds(lengthMs(decoded))],
    ],
    // The end needs trimming too: FFmpeg counts `-t` from the keyframe a seek
    // lands on, so decoding can run past the stretch by the lead.
    trim: isMpegTs
      ? `start=${seconds(stretch.startMs)}:end=${seconds(stretch.endMs)}`
      : undefined,
  };
}

/** Writes a time as FFmpeg options and filters take it. */
export function seconds(ms: number): string {
  return (ms / 1_000).toFixed(3);
}
