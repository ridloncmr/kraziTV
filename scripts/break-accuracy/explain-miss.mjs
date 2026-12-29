// Reads one FFmpeg report of the seconds around a missed mark, and says what
// stood in the way. Pure, so it is tested without media.
//
// Needs `npm run build:node` first. The limits are the detector's own, read from
// its build because the package has no reason to export them.

import {
  CROWDED_MS,
  MIN_SILENCE_MS,
  SILENCE_DB,
} from "../../packages/media/dist/break-detection/detection-thresholds.js";
import { FOUND_WITHIN_MS } from "./compare-with-marks.mjs";

/** Quieter than any sound a file can hold. */
const DIGITAL_SILENCE_DB = -200;

/** How long each level the report prints covers. */
export const LEVEL_MS = 50;

const BLACK = /black_start:([\d.]+) black_end:([\d.]+)/;
const LEVEL_TIME = /pts_time:([\d.]+)/;
const LEVEL = /Peak_level=(\S+)/;

/**
 * Explains a miss from what the report saw and heard. `quietestDb` is the level
 * the sound stayed below for as long as a silence lasts, at the black when there
 * is any; null when there is too little sound to say.
 */
export function explainMiss(report, markMs, trustedMs) {
  const near = {
    startMs: markMs - FOUND_WITHIN_MS,
    endMs: markMs + FOUND_WITHIN_MS,
  };
  const black = readBlack(report).filter((stretch) => overlaps(stretch, near));
  const places = black.length > 0 ? black : [near];
  const quietestDb = quietest(readLevels(report), places);
  const isSilent = quietestDb !== null && quietestDb < SILENCE_DB;

  if (black.length === 0) {
    return { reason: isSilent ? "silent, not black" : "neither", quietestDb };
  }
  if (!isSilent) return { reason: "black, with sound", quietestDb };
  const gaveWay = trustedMs.some(
    (instantMs) => Math.abs(instantMs - markMs) <= CROWDED_MS,
  );
  return {
    reason: gaveWay ? "gave way to another point" : "black and silent",
    quietestDb,
  };
}

/** The black stretches `blackdetect` printed. */
function readBlack(report) {
  return report.split("\n").flatMap((line) => {
    const match = BLACK.exec(line);
    return match === null
      ? []
      : [{ startMs: match[1] * 1_000, endMs: match[2] * 1_000 }];
  });
}

/** The loudest sample of each short stretch, as `ametadata` printed them. */
function readLevels(report) {
  const levels = [];
  let startMs = null;
  for (const line of report.split("\n")) {
    const time = LEVEL_TIME.exec(line);
    if (time !== null) startMs = time[1] * 1_000;
    const level = LEVEL.exec(line);
    if (level === null || startMs === null) continue;
    // FFmpeg prints `-inf` for digital silence, which JSON cannot hold.
    const db = level[1] === "-inf" ? DIGITAL_SILENCE_DB : Number(level[1]);
    levels.push({ startMs, endMs: startMs + LEVEL_MS, db });
  }
  return levels;
}

/** The lowest level held for a whole silence that touches one of the places. */
function quietest(levels, places) {
  const length = MIN_SILENCE_MS / LEVEL_MS;
  const held = levels
    .map((_, index) => levels.slice(index, index + length))
    .filter(
      (run) =>
        run.length === length &&
        places.some((place) =>
          overlaps(
            { startMs: run[0].startMs, endMs: run[length - 1].endMs },
            place,
          ),
        ),
    )
    .map((run) => Math.max(...run.map(({ db }) => db)));
  return held.length === 0 ? null : Math.min(...held);
}

/** Whether two stretches share any time. */
function overlaps(a, b) {
  return a.startMs < b.endMs && b.startMs < a.endMs;
}
