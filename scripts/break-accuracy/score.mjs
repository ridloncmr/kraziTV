// Scores the trust rules as they are now against `recorded-run.json`, with no
// media and no decoding. Run it after every change to the rules.
//
// Needs `npm run build:node` first, or it scores the rules as last built.
//
// Usage:
//   node scripts/break-accuracy/score.mjs

import { BREAK_RULES_VERSION } from "@krazitv/media";
import { summarize } from "./compare-with-marks.mjs";
import { judgeFile } from "./judge-file.mjs";
import { readRecordedRun } from "./recorded-run.mjs";

const files = readRecordedRun();
console.log(`Rules version ${BREAK_RULES_VERSION}`);
for (const [name, isMovie] of [
  ["Episodes", false],
  ["Movies", true],
]) {
  const kind = files.filter((file) => file.isMovie === isMovie);
  const { marks, found, foundShare, trusted, onMark, onMarkShare } = summarize(
    kind.map(judgeFile),
  );
  console.log(`${name}: ${kind.length} files`);
  console.log(`  Marks found: ${found} of ${marks} (${percent(foundShare)})`);
  console.log(
    `  Trusted points on a mark: ${onMark} of ${trusted} (${percent(onMarkShare)})`,
  );
}

/** Words a share for reading, to the tenth of a percent. */
function percent(share) {
  return share === null ? "none" : `${(share * 100).toFixed(1)}%`;
}
