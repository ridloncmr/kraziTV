import { expect, it } from "vitest";

import { summarize } from "./compare-with-marks.mjs";
import { judgeFile } from "./judge-file.mjs";
import { readRecordedRun } from "./recorded-run.mjs";

// A change here means the trust rules, or the recorded run, now score
// differently. Update the spec's Accuracy section with it.
it.each([
  {
    kind: "episodes",
    isMovie: false,
    score: {
      files: 110,
      marks: 548,
      found: 122,
      trusted: 154,
      onMark: 121,
      withoutBreaks: 51,
    },
  },
  {
    kind: "movies",
    isMovie: true,
    score: {
      files: 24,
      marks: 467,
      found: 10,
      trusted: 17,
      onMark: 10,
      withoutBreaks: 15,
    },
  },
])("scores the recorded $kind with their marks withheld", (row) => {
  const files = readRecordedRun().filter(
    ({ isMovie }) => isMovie === row.isMovie,
  );

  expect(summarize(files.map(judgeFile))).toMatchObject(row.score);
});
