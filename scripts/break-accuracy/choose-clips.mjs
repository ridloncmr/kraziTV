// Chooses the instants the owner's short video may show. Pure, so it is tested
// without media.
//
// Needs `npm run build:node` first, since it uses the real rules.

import { deriveBreakPoints, usableChapterMarks } from "@krazitv/media";
import { compareWithMarks } from "./compare-with-marks.mjs";
import { spreadPicks } from "./spread-picks.mjs";

const NO_EDITS = { addedMs: [], removedMs: [], noBreaks: false };

/**
 * The points kraziTV would use in one checked file with no chapter mark near
 * them, usable or not. The rules see the marks here, as they do in kraziTV.
 */
export function foundPoints({ isMovie, durationMs, marksMs, candidates }) {
  const points = deriveBreakPoints(
    { candidates, chapters: asChapters(marksMs), edits: NO_EDITS },
    { isMovie, durationMs },
  );
  const trustedMs = points
    .filter(({ trust }) => trust === "trusted")
    .map(({ instantMs }) => instantMs);
  return compareWithMarks(marksMs, trustedMs).unmatchedMs;
}

/** The marks kraziTV would use as breaks in one file. */
export function usableMarks({ isMovie, durationMs, marksMs }) {
  const facts = { isMovie, durationMs };
  return usableChapterMarks(asChapters(marksMs), facts).map(
    ({ startMs }) => startMs,
  );
}

/**
 * Every instant `instantsOf` gives for some files, in the order to try them: one
 * from each show or movie before a second from any.
 */
export function spreadInstants(files, instantsOf, seed) {
  return spreadPicks(
    files.flatMap((file) =>
      instantsOf(file).map((instantMs) => ({
        show: file.show,
        file: file.path,
        isMovie: file.isMovie,
        hasMarks: file.marksMs.length > 0,
        instantMs,
        // The spread sorts by path, so each instant needs its own.
        path: `${file.path}#${instantMs}`,
      })),
    ),
    seed,
  );
}

/** Reads bare times as the marks of a file. */
function asChapters(marksMs) {
  return marksMs.map((startMs) => ({ startMs, title: null }));
}
