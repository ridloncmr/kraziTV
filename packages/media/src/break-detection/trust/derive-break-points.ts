import type { ChapterMark } from "../../probe/contracts.js";
import type {
  BreakCandidate,
  BreakDetectionFacts,
  BreakEvidence,
  BreakPoint,
} from "../contracts.js";
import {
  CROWDED_MS,
  LONG_BLACK_MS,
  NEAR_MS,
  VERDICTS,
} from "../detection-thresholds.js";
import { isPastIgnoredEdges } from "../ignored-edges.js";
import { usableChapterMarks } from "./usable-chapter-marks.js";

/** An instant and its evidence, before the rules say what it is worth. */
type Moment = Omit<BreakPoint, "origin" | "trust">;

/**
 * Turns the evidence about one file into its break points, in file order.
 * Evidence the rules drop gives no point. Trust is derived here each time and
 * never stored, so new rules apply to every file without decoding it again.
 */
export function deriveBreakPoints(
  { candidates, chapters, edits }: BreakEvidence,
  facts: Pick<BreakDetectionFacts, "durationMs" | "isMovie">,
): BreakPoint[] {
  if (edits.noBreaks) return [];

  const marks = usableChapterMarks(chapters, facts);
  // The owner's instant is exact, so nearby evidence describes it, never moves it.
  const owned = edits.addedMs.map((instantMs): BreakPoint => ({
    ...evidenceNear(candidates, instantMs),
    chapter: nearestMark(marks, instantMs),
    origin: "owner",
    trust: "trusted",
  }));

  // The owner has settled these instants. A rescan can find the same pause a
  // little to one side, so whatever is near one is settled too.
  const settled = [...edits.addedMs, ...edits.removedMs];
  const isOpen = (instantMs: number) =>
    !settled.some((other) => isWithin(NEAR_MS, instantMs, other));
  const open = candidates.filter(({ instantMs }) => isOpen(instantMs));
  const found = open.filter(({ instantMs }) =>
    isPastIgnoredEdges(instantMs, facts),
  );
  const openMarks = marks.filter(({ startMs }) => isOpen(startMs));
  // Only a moment both dark and silent is a better instant than a mark's own.
  // Dialogue pauses every few seconds, so weaker evidence never moves a mark.
  const pauses = found.filter(isDarkAndSilent);
  const weaker = found.filter((candidate) => !isDarkAndSilent(candidate));
  const unmoved = openMarks.filter(
    ({ startMs }) =>
      !pauses.some(({ instantMs }) => isWithin(NEAR_MS, instantMs, startMs)),
  );
  const moments: Moment[] = [
    ...pauses.map((pause) => ({
      ...pause,
      chapter: nearestMark(openMarks, pause.instantMs),
    })),
    ...unmoved.map((chapter) => ({
      // No break may move into an ignored end, but black there is still near.
      ...evidenceNear(open, chapter.startMs),
      chapter,
    })),
    // Evidence near an unmoved mark describes that mark. The rest stands alone,
    // even near a mark that moved, whose trust it must not borrow.
    ...weaker
      .filter(({ instantMs }) => nearestMark(unmoved, instantMs) === null)
      .map((candidate) => ({ ...candidate, chapter: null })),
  ];
  const judged = moments.flatMap((moment): BreakPoint[] => {
    const trust = verdict(moment)[facts.isMovie ? "movie" : "show"];
    const origin = moment.chapter === null ? "found" : "chapter";
    return trust === "dropped" ? [] : [{ ...moment, origin, trust }];
  });

  return [
    ...thinCrowded(
      owned,
      judged.filter(({ trust }) => trust === "trusted"),
    ),
    ...judged.filter(({ trust }) => trust === "possible"),
  ].sort((a, b) => a.instantMs - b.instantMs);
}

/** Finds the row of the trust table a moment's evidence belongs to. */
function verdict({ blackMs, silenceMs, chapter }: Moment) {
  const hasBlack = blackMs > 0;
  const hasSilence = silenceMs !== null;
  if (chapter !== null) {
    return hasBlack || hasSilence
      ? VERDICTS.chapterWithBlackOrSilence
      : VERDICTS.chapterAlone;
  }
  if (!hasBlack) return VERDICTS.silenceAlone;
  if (!hasSilence) return VERDICTS.blackAlone;
  return blackMs >= LONG_BLACK_MS
    ? VERDICTS.longBlackWithSilence
    : VERDICTS.shortBlackWithSilence;
}

/**
 * Keeps the best of trusted points crowded together. The owner's points all
 * stay, and others give way to them. A point gives way only to one that is
 * itself kept.
 */
function thinCrowded(
  owned: readonly BreakPoint[],
  trusted: readonly BreakPoint[],
): BreakPoint[] {
  const kept = [...owned];
  for (const point of trusted.toSorted(byBestEvidence)) {
    const isCrowded = kept.some(({ instantMs }) =>
      isWithin(CROWDED_MS, instantMs, point.instantMs),
    );
    if (!isCrowded) kept.push(point);
  }
  return kept;
}

/** Puts the longest black first, then the longest silence, then the earliest. */
function byBestEvidence(a: BreakCandidate, b: BreakCandidate): number {
  return (
    b.blackMs - a.blackMs ||
    (b.silenceMs ?? 0) - (a.silenceMs ?? 0) ||
    a.instantMs - b.instantMs
  );
}

/** Whether a moment has both signs of a real pause, not just one. */
function isDarkAndSilent({ blackMs, silenceMs }: BreakCandidate): boolean {
  return blackMs > 0 && silenceMs !== null;
}

/**
 * Describes a fixed instant by the best evidence near it, never moving it. The
 * closest would let a pause in the dialogue hide the black that `thinCrowded`
 * weighs. One moment's evidence only: black and silence from two are no fade.
 */
function evidenceNear(
  candidates: readonly BreakCandidate[],
  instantMs: number,
): BreakCandidate {
  const [best] = candidates
    .filter((candidate) => isWithin(NEAR_MS, candidate.instantMs, instantMs))
    .sort(byBestEvidence);
  return {
    instantMs,
    blackMs: best?.blackMs ?? 0,
    silenceMs: best?.silenceMs ?? null,
  };
}

/** The closest chapter mark that is near an instant, or null when none is. */
function nearestMark(
  marks: readonly ChapterMark[],
  instantMs: number,
): ChapterMark | null {
  const distance = ({ startMs }: ChapterMark) => Math.abs(startMs - instantMs);
  const [closest] = marks
    .filter(({ startMs }) => isWithin(NEAR_MS, startMs, instantMs))
    .sort((a, b) => distance(a) - distance(b));
  return closest ?? null;
}

/** Whether two instants are at most a distance apart. */
function isWithin(distanceMs: number, a: number, b: number): boolean {
  return Math.abs(a - b) <= distanceMs;
}
