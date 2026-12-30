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

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { drawFrames } from "./draw-frames.mjs";
import { judgeFile } from "./judge-file.mjs";
import { openRunFolder } from "./run-folder.mjs";
import { spreadPicks } from "./spread-picks.mjs";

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
drawFrames(frames, rows);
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
