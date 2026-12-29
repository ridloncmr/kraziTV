// The accuracy test's fixture: `recorded-run.json`, what one real run found, as
// times only. It names no file and holds no media, so it can be committed, and
// a change to the trust rules can be scored again without decoding. Each file's
// `rulesVersion` is the one its picture was decoded under. A later version that
// changed how black is found makes that file's evidence out of date.
//
// The file now here joins two passes over the same files. Every `tookMs`, and
// the order the files finished in, are from the first, under version 5, so they
// are one real run. The second, under version 7, replaced the evidence of the
// files whose trust it could change. `record.mjs` writes one pass, so the two
// were joined by hand.

import { readFileSync, writeFileSync } from "node:fs";

const FIXTURE = new URL("./recorded-run.json", import.meta.url);

/** Reads the recorded files in the order their checks finished. */
export function readRecordedRun() {
  return JSON.parse(readFileSync(FIXTURE, "utf8")).files.map((file) => ({
    ...file,
    candidates: file.candidates.map(([instantMs, blackMs, silenceMs]) => ({
      instantMs,
      blackMs,
      silenceMs,
    })),
  }));
}

/**
 * Writes the fixture from checked files. Silences with no black are left out:
 * an episode has hundreds, and without its marks the rules drop every one.
 */
export function writeRecordedRun(files) {
  const recorded = files.map(
    ({ rulesVersion, isMovie, durationMs, tookMs, marksMs, candidates }) => ({
      rulesVersion,
      isMovie,
      durationMs,
      tookMs,
      marksMs,
      candidates: candidates
        .filter(({ blackMs }) => blackMs > 0)
        .map(({ instantMs, blackMs, silenceMs }) => [
          instantMs,
          blackMs,
          silenceMs,
        ]),
    }),
  );
  writeFileSync(FIXTURE, `${JSON.stringify({ files: recorded }, null, 2)}\n`);
}
