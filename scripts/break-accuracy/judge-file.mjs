// Applies the trust rules to one checked file with its marks withheld, and
// compares what they trust with those marks.
//
// Needs `npm run build:node` first, since it uses the real rules.

import { deriveBreakPoints, usableChapterMarks } from "@krazitv/media";
import { compareWithMarks } from "./compare-with-marks.mjs";

const NO_EDITS = { addedMs: [], removedMs: [], noBreaks: false };

/** Compares the usable marks of a file with the points trusted without them. */
export function judgeFile({ isMovie, durationMs, marksMs, candidates }) {
  const facts = { isMovie, durationMs };
  const chapters = marksMs.map((startMs) => ({ startMs, title: null }));
  const usable = usableChapterMarks(chapters, facts);
  const points = deriveBreakPoints(
    { candidates, chapters: [], edits: NO_EDITS },
    facts,
  );
  return compareWithMarks(
    usable.map(({ startMs }) => startMs),
    points
      .filter(({ trust }) => trust === "trusted")
      .map(({ instantMs }) => instantMs),
  );
}
