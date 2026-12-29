// Writes `recorded-run.json` from a run folder `check-files.mjs` has finished,
// leaving out every path. Run `npm run format:write` afterwards.
//
// Usage:
//   node scripts/break-accuracy/record.mjs --run <folder>

import { parseArgs } from "node:util";
import { writeRecordedRun } from "./recorded-run.mjs";
import { openRunFolder } from "./run-folder.mjs";

const { values } = parseArgs({ options: { run: { type: "string" } } });
if (!values.run) {
  console.error("Give --run <folder>, the one check-files.mjs finished.");
  process.exit(1);
}

const checked = openRunFolder(values.run).readChecked();
writeRecordedRun(checked);
console.log(`Recorded ${checked.length} files.`);
