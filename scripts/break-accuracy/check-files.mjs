// Runs the break detector over the files `pick.mjs` chose, one at a time and at
// low priority. It decodes media, so it takes about half a minute an episode
// and longer a movie. A stopped run continues with the files left.
//
// Needs `npm run build:node` first. `--at-most` ends the run early, so a caller
// can let other work have the machine between files. Exits with 3 while files
// are left, and with 0 when none are.
//
// Usage:
//   node scripts/break-accuracy/check-files.mjs --run <folder> --at-most 1

import { parseArgs } from "node:util";
import { BREAK_RULES_VERSION, detectBreaks } from "@krazitv/media";
import { NodeProcessSpawner } from "@krazitv/process";
import { openRunFolder } from "./run-folder.mjs";

const FILES_LEFT = 3;

const { values } = parseArgs({
  options: {
    run: { type: "string" },
    "at-most": { type: "string", default: "Infinity" },
  },
});
if (!values.run) {
  console.error("Give --run <folder>, the one pick.mjs filled.");
  process.exit(1);
}

const run = openRunFolder(values.run);
const done = new Set(run.results.read().map(({ path }) => path));
const left = run.picks.read().filter(({ path }) => !done.has(path));
const tools = {
  ffmpegPath: process.env.FFMPEG_PATH || "ffmpeg",
  spawner: new NodeProcessSpawner({
    lowPriority: { onFailure: (error) => console.warn(error) },
  }),
};

for (const { path, durationMs, hasAudio, isMovie } of left.splice(
  0,
  Number(values["at-most"]),
)) {
  // The marks are not passed on: the detector never sees them.
  const facts = { durationMs, hasAudio, isMovie };
  try {
    const { candidates, tookMs } = await detectBreaks(
      path,
      facts,
      tools,
      new AbortController(),
    );
    run.results.add({
      path,
      rulesVersion: BREAK_RULES_VERSION,
      candidates,
      tookMs,
    });
    console.log(`${Math.round(tookMs / 1_000)} s  ${path}`);
  } catch (error) {
    // Kept, so a file that cannot be decoded is reported and not tried forever.
    run.results.add({ path, failure: String(error) });
    console.warn(`Failed  ${path}: ${error}`);
  }
}
console.log(`${left.length} files left.`);
if (left.length > 0) process.exitCode = FILES_LEFT;
