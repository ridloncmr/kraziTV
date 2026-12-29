// Draws the frames around a sample of trusted points that have no chapter mark
// near them, for an agent to look at: such a point may be a good break the
// marks leave out, or a bad one. `--missed` draws the marks the detector missed
// instead. It decodes a few seconds of media for each.
//
// Needs `npm run build:node` first. Writes `sheet-01.jpg` and so on, with one
// a row from 2 seconds before to 2 after, and `key.json` with each row's
// file and time. Both name or show the library, so they stay in the run folder.
//
// Usage:
//   node scripts/break-accuracy/show-frames.mjs --run <folder> --count 40

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { judgeFile } from "./judge-file.mjs";
import { openRunFolder } from "./run-folder.mjs";
import { spreadPicks } from "./spread-picks.mjs";

const EACH_SIDE_S = 2;
const FRAMES_PER_SECOND = 2;
const ROWS_PER_SHEET = 8;
const columns = EACH_SIDE_S * 2 * FRAMES_PER_SECOND + 1;

const { values } = parseArgs({
  options: {
    run: { type: "string" },
    count: { type: "string", default: "40" },
    missed: { type: "boolean", default: false },
    seed: { type: "string", default: "1" },
  },
});
if (!values.run) {
  console.error("Give --run <folder>, the one check-files.mjs finished.");
  process.exit(1);
}

const instants = openRunFolder(values.run)
  .readChecked()
  .flatMap((file) => {
    const { missedMs, unmatchedMs } = judgeFile(file);
    return (values.missed ? missedMs : unmatchedMs).map((instantMs) => ({
      file: file.path,
      show: file.show,
      instantMs,
      // The spread sorts by path, so each point needs its own.
      path: `${file.path}#${instantMs}`,
    }));
  });
const rows = spreadPicks(instants, values.seed).slice(0, Number(values.count));

const frames = join(values.run, values.missed ? "missed-frames" : "frames");
rmSync(frames, { recursive: true, force: true });
mkdirSync(frames);
for (const [index, { file, instantMs }] of rows.entries()) {
  ffmpeg([
    ...["-ss", String(instantMs / 1_000 - EACH_SIDE_S), "-i", file],
    ...["-map", "0:V:0", "-frames:v", "1", "-vf"],
    // Padded to one size, so rows from any file can be stacked.
    `fps=${FRAMES_PER_SECOND},scale=200:112:force_original_aspect_ratio=decrease,` +
      `pad=200:112:-1:-1:color=gray,setsar=1,tile=${columns}x1:padding=4`,
    join(frames, `row-${pad(index + 1)}.jpg`),
  ]);
}
ffmpeg([
  ...["-start_number", "1", "-i", join(frames, "row-%02d.jpg")],
  ...["-vf", `tile=1x${ROWS_PER_SHEET}:padding=4`],
  join(frames, "sheet-%02d.jpg"),
]);
writeFileSync(
  join(frames, "key.json"),
  JSON.stringify(
    rows.map(({ file, instantMs }, index) => ({
      row: index + 1,
      file,
      instantMs,
    })),
    null,
    2,
  ),
);
console.log(`Drew ${rows.length} of ${instants.length} instants in ${frames}`);

/** Runs FFmpeg to its end, and stops the script if it fails. */
function ffmpeg(args) {
  execFileSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
}

/** Numbers a file so that names sort in order. */
function pad(number) {
  return String(number).padStart(2, "0");
}
