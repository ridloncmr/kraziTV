import type { TimeSpan } from "../contracts.js";
import {
  BLACK_LEVEL,
  BLACK_PICTURE_SHARE,
  MIN_BLACK_MS,
  MIN_KEYFRAME_BLACK_MS,
} from "../detection-thresholds.js";
import { FILE_TIMES, seekStretch } from "../decoding/seek-stretch.js";

/** Decodes every frame of one stretch, looking for black. */
export function buildWindowArguments(path: string, window: TimeSpan): string[] {
  const { inputOptions, trim } = seekStretch(path, window);
  return buildBlackArguments(
    path,
    inputOptions,
    MIN_BLACK_MS,
    // Black outside the window belongs to no silence, so it must not be reported.
    trim === undefined ? [] : [`trim=${trim}`],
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
    `blackdetect=d=${minBlackMs / 1_000}:pic_th=${BLACK_PICTURE_SHARE}:pix_th=${BLACK_LEVEL}`,
  ];
  return [
    ...["-nostdin", "-nostats", "-v", "info", ...FILE_TIMES],
    ...[...inputOptions, "-i", path, "-map", "0:V:0"],
    ...["-vf", filters.join(","), "-f", "null", "-"],
  ];
}
