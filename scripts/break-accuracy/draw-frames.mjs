// Draws the frames around instants in media files, for an agent to look at.

import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runFfmpeg } from "./run-ffmpeg.mjs";

const EACH_SIDE_S = 2;
const FRAMES_PER_SECOND = 2;
const ROWS_PER_SHEET = 8;
const columns = EACH_SIDE_S * 2 * FRAMES_PER_SECOND + 1;

/**
 * Fills a new folder with `sheet-01.jpg` and so on. Each row is one instant, in
 * the order given, from 2 seconds before to 2 after.
 */
export function drawFrames(folder, instants) {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  for (const [index, { file, instantMs }] of instants.entries()) {
    runFfmpeg([
      ...["-ss", String(instantMs / 1_000 - EACH_SIDE_S), "-i", file],
      ...["-map", "0:V:0", "-frames:v", "1", "-vf"],
      // Padded to one size, so rows from any file can be stacked.
      `fps=${FRAMES_PER_SECOND},scale=200:112:force_original_aspect_ratio=decrease,` +
        `pad=200:112:-1:-1:color=gray,setsar=1,tile=${columns}x1:padding=4`,
      join(folder, `row-${String(index + 1).padStart(2, "0")}.jpg`),
    ]);
  }
  runFfmpeg([
    ...["-start_number", "1", "-i", join(folder, "row-%02d.jpg")],
    ...["-vf", `tile=1x${ROWS_PER_SHEET}:padding=4`],
    join(folder, "sheet-%02d.jpg"),
  ]);
}
