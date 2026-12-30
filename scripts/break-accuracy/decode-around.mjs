// Decodes the few seconds around a chapter mark, for `explain-miss.mjs` to read.
//
// Needs `npm run build:node` first, since it uses the detector's own limits.

import { spawnSync } from "node:child_process";
import {
  BLACK_LEVEL,
  BLACK_PICTURE_SHARE,
  MIN_BLACK_MS,
} from "../../packages/media/dist/break-detection/detection-thresholds.js";
import { LEVEL_MS } from "./explain-miss.mjs";

// As near as a point must be to have found the mark, and a little more so that
// black or silence cut off by the edge still shows.
const EACH_SIDE_MS = 4_000;
const SAMPLE_RATE = 48_000;

/**
 * Reads the black and the sound level around a mark. The black thresholds are the
 * detector's own, and the level of each short stretch follows.
 */
export function decodeAround(path, markMs) {
  const startMs = Math.max(0, markMs - EACH_SIDE_MS);
  const { stderr, status } = spawnSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      ...["-nostdin", "-nostats", "-v", "info", "-copyts", "-start_at_zero"],
      ...[
        "-ss",
        String(startMs / 1_000),
        "-t",
        String((EACH_SIDE_MS * 2) / 1_000),
      ],
      ...["-i", path, "-map", "0:V:0", "-map", "0:a:0"],
      ...[
        "-vf",
        "scale=320:-2,tpad=stop=1:color=white," +
          `blackdetect=d=${MIN_BLACK_MS / 1_000}:pic_th=${BLACK_PICTURE_SHARE}:pix_th=${BLACK_LEVEL}`,
      ],
      "-af",
      `aresample=${SAMPLE_RATE},asetnsamples=${(SAMPLE_RATE * LEVEL_MS) / 1_000},astats=metadata=1:reset=1,ametadata=mode=print:key=lavfi.astats.Overall.Peak_level`,
      ...["-f", "null", "-"],
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (status !== 0) throw new Error(`FFmpeg failed on ${path}: ${stderr}`);
  return stderr;
}
