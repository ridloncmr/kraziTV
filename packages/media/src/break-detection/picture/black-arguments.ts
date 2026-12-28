import { extname } from "node:path";

import type { TimeSpan } from "../contracts.js";
import {
  BLACK_PICTURE_SHARE,
  MIN_BLACK_MS,
  MIN_KEYFRAME_BLACK_MS,
} from "../detection-thresholds.js";
import { lengthMs } from "../time-spans.js";

/**
 * How much earlier an MPEG-TS window starts decoding. FFmpeg seeks those files
 * to the next keyframe, not the one before, so the window's start, or all of
 * it, would be silently skipped. Keyframes further apart than this still can.
 */
const MPEG_TS_LEAD_MS = 12_000;

/** Decodes every frame of one stretch, looking for black. */
export function buildWindowArguments(path: string, window: TimeSpan): string[] {
  // Other containers seek exactly, and a lead would only slow them down.
  const isMpegTs = extname(path).toLowerCase() === ".ts";
  const decoded: TimeSpan = {
    startMs: Math.max(0, window.startMs - (isMpegTs ? MPEG_TS_LEAD_MS : 0)),
    endMs: window.endMs,
  };
  return buildBlackArguments(
    path,
    ["-ss", seconds(decoded.startMs), "-t", seconds(lengthMs(decoded))],
    MIN_BLACK_MS,
    // Black outside the window belongs to no silence, so it must not be
    // reported. The end needs trimming too: FFmpeg counts `-t` from the
    // keyframe a seek lands on, so decoding can run past the window by the lead.
    isMpegTs
      ? [`trim=start=${seconds(window.startMs)}:end=${seconds(window.endMs)}`]
      : [],
  );
}

/** Decodes only the keyframes of a whole file, looking for long black. */
export function buildKeyframeArguments(path: string): string[] {
  return buildBlackArguments(
    path,
    ["-skip_frame", "nokey"],
    MIN_KEYFRAME_BLACK_MS,
  );
}

/**
 * Builds a decode whose report `parseBlackReport` reads. `0:V:0` is the first
 * picture that is not cover art, shrunk because black needs no detail.
 *
 * `-copyts -start_at_zero` prints times from the file's start. Without it a
 * seek in an MPEG-TS file prints times that are off by its first timestamp.
 * FFmpeg 6.1 ends black at the last frame's start, and drops it when that
 * leaves too little, so a white frame is added to end it properly.
 */
function buildBlackArguments(
  path: string,
  inputOptions: string[],
  minBlackMs: number,
  firstFilters: string[] = [],
): string[] {
  const filters = [
    ...firstFilters,
    "scale=320:-2",
    "tpad=stop=1:color=white",
    `blackdetect=d=${minBlackMs / 1_000}:pic_th=${BLACK_PICTURE_SHARE}`,
  ];
  return [
    ...["-nostdin", "-nostats", "-v", "info", "-copyts", "-start_at_zero"],
    ...[...inputOptions, "-i", path, "-map", "0:V:0"],
    ...["-vf", filters.join(","), "-f", "null", "-"],
  ];
}

/** Writes a time as FFmpeg options take it. */
function seconds(ms: number): string {
  return (ms / 1_000).toFixed(3);
}
