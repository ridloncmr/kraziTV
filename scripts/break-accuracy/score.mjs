// Scores the trust rules as they are now against `recorded-run.json`, with no
// media and no decoding. Run it after every change to the rules. `--run` scores
// a run folder that is not recorded instead.
//
// Needs `npm run build:node` first, or it scores the rules as last built.
//
// Usage:
//   node scripts/break-accuracy/score.mjs [--run <folder>]

import { parseArgs } from "node:util";
import { BREAK_RULES_VERSION } from "@krazitv/media";
import { summarize } from "./compare-with-marks.mjs";
import { judgeFile } from "./judge-file.mjs";
import { readRecordedRun } from "./recorded-run.mjs";
import { openRunFolder } from "./run-folder.mjs";

const { values } = parseArgs({ options: { run: { type: "string" } } });
const files = values.run
  ? openRunFolder(values.run).readChecked()
  : readRecordedRun();
console.log(`Trust judged by rules version ${BREAK_RULES_VERSION}`);
for (const [version, decoded] of Map.groupBy(
  files,
  ({ rulesVersion }) => rulesVersion,
)) {
  console.log(`  Decoded under version ${version}: ${decoded.length} files`);
}
for (const [name, isMovie] of [
  ["Episodes", false],
  ["Movies", true],
]) {
  const kind = files.filter((file) => file.isMovie === isMovie);
  const score = summarize(kind.map(judgeFile));
  const { marks, found, foundShare, trusted, onMark, onMarkShare } = score;
  console.log(`${name}: ${kind.length} files`);
  console.log(`  Marks found: ${found} of ${marks} (${percent(foundShare)})`);
  console.log(
    `  Trusted points on a mark: ${onMark} of ${trusted} (${percent(onMarkShare)})`,
  );
  console.log(
    `  Files with no trusted point: ${score.withoutBreaks} (${percent(score.withoutBreaksShare)})`,
  );
}

/** Words a share for reading, to the tenth of a percent. */
function percent(share) {
  return share === null ? "none" : `${(share * 100).toFixed(1)}%`;
}
