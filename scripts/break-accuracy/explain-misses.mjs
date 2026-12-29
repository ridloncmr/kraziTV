// Says why the detector missed each episode mark it missed, by decoding a few
// seconds around it. It answers the spec's open question of how many shows fade
// to black with background noise instead of silence.
//
// Needs `npm run build:node` first. Writes `misses.json` in the run folder.
//
// Usage:
//   node scripts/break-accuracy/explain-misses.mjs --run <folder>

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  BLACK_LEVEL,
  BLACK_PICTURE_SHARE,
  MIN_BLACK_MS,
} from "../../packages/media/dist/break-detection/detection-thresholds.js";
import { explainMiss, LEVEL_MS } from "./explain-miss.mjs";
import { judgeFile } from "./judge-file.mjs";
import { openRunFolder } from "./run-folder.mjs";

// As near as a point must be to have found the mark, and a little more so that
// black or silence cut off by the edge still shows.
const EACH_SIDE_MS = 4_000;
const SAMPLE_RATE = 48_000;

const { values } = parseArgs({ options: { run: { type: "string" } } });
if (!values.run) {
  console.error("Give --run <folder>, the one check-files.mjs finished.");
  process.exit(1);
}

const misses = openRunFolder(values.run)
  .readChecked()
  .filter(({ isMovie }) => !isMovie)
  .flatMap((file) => {
    const { missedMs, foundMs, unmatchedMs } = judgeFile(file);
    const trustedMs = [...foundMs, ...unmatchedMs];
    return missedMs.map((markMs) => ({
      path: file.path,
      markMs,
      ...explainMiss(decodeAround(file.path, markMs), markMs, trustedMs),
    }));
  });
writeFileSync(join(values.run, "misses.json"), JSON.stringify(misses, null, 2));
for (const [reason, group] of Map.groupBy(misses, ({ reason }) => reason)) {
  console.log(`${group.length}  ${reason}`);
}

/**
 * Reads the black and the sound level around a mark. The black thresholds are the
 * detector's own, and the level of each short stretch follows.
 */
function decodeAround(path, markMs) {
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
