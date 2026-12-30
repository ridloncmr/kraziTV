// Says why the detector missed each episode mark it missed, by decoding a few
// seconds around it. It answers the spec's open question of how many shows fade
// to black with background noise instead of silence.
//
// Needs `npm run build:node` first. Writes `misses.json` in the run folder.
//
// Usage:
//   node scripts/break-accuracy/explain-misses.mjs --run <folder>

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { decodeAround } from "./decode-around.mjs";
import { explainMiss } from "./explain-miss.mjs";
import { judgeFile } from "./judge-file.mjs";
import { openRunFolder } from "./run-folder.mjs";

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
