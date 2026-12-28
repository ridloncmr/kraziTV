import type { TimeSpan } from "../contracts.js";
import {
  BLACK_PICTURE_SHARE,
  MIN_BLACK_MS,
  MIN_KEYFRAME_BLACK_MS,
} from "../detection-thresholds.js";
import { lengthMs } from "../time-spans.js";

/** Decodes every frame of one stretch, looking for black. */
export function buildWindowArguments(path: string, window: TimeSpan): string[] {
  return buildBlackArguments(
    path,
    [...["-ss", seconds(window.startMs)], ...["-t", seconds(lengthMs(window))]],
    MIN_BLACK_MS,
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
): string[] {
  const filters = [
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
