import type { ChapterMark } from "../../probe/contracts.js";
import type {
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
  const owned = edits.addedMs.map((instantMs): BreakPoint => {
    const candidate = nearest(candidates, instantMs, (each) => each.instantMs);
    return {
      instantMs,
      blackMs: candidate?.blackMs ?? 0,
      silenceMs: candidate?.silenceMs ?? null,
      chapter: nearestMark(marks, instantMs),
      origin: "owner",
      trust: "trusted",
    };
  });

  // The owner has settled these instants. A rescan can find the same pause a
  // little to one side, so whatever is near one is settled too.
  const settled = [...edits.addedMs, ...edits.removedMs];
  const isOpen = (instantMs: number) =>
    !settled.some((other) => isWithin(NEAR_MS, instantMs, other));
  const found = candidates.filter(
    ({ instantMs }) =>
      isOpen(instantMs) && isPastIgnoredEdges(instantMs, facts),
  );
  const openMarks = marks.filter(({ startMs }) => isOpen(startMs));
  // A mark near a candidate becomes that candidate's evidence, so the break
  // falls in the dark instead of seconds away from it.
  const lone = openMarks.filter(
    ({ startMs }) =>
      !found.some(({ instantMs }) => isWithin(NEAR_MS, instantMs, startMs)),
  );
  const moments: Moment[] = [
    ...found.map((candidate) => ({
      ...candidate,
      chapter: nearestMark(openMarks, candidate.instantMs),
    })),
    ...lone.map((chapter) => ({
      instantMs: chapter.startMs,
      blackMs: 0,
      silenceMs: null,
      chapter,
    })),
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
 * Keeps the best of trusted points crowded together: the longest black, then
 * the longest silence, then the earliest. The owner's points all stay, and
 * others give way to them. A point gives way only to one that is itself kept.
 */
function thinCrowded(
  owned: readonly BreakPoint[],
  trusted: readonly BreakPoint[],
): BreakPoint[] {
  const kept = [...owned];
  for (const point of trusted.toSorted(
    (a, b) =>
      b.blackMs - a.blackMs ||
      (b.silenceMs ?? 0) - (a.silenceMs ?? 0) ||
      a.instantMs - b.instantMs,
  )) {
    const isCrowded = kept.some(({ instantMs }) =>
      isWithin(CROWDED_MS, instantMs, point.instantMs),
    );
    if (!isCrowded) kept.push(point);
  }
  return kept;
}

/** The closest item that is near an instant, or undefined when none is. */
function nearest<Item>(
  items: readonly Item[],
  instantMs: number,
  instantOf: (item: Item) => number,
): Item | undefined {
  const distance = (item: Item) => Math.abs(instantOf(item) - instantMs);
  return items
    .filter((item) => isWithin(NEAR_MS, instantOf(item), instantMs))
    .sort((a, b) => distance(a) - distance(b))[0];
}

/** The closest chapter mark that is near an instant, or null when none is. */
function nearestMark(
  marks: readonly ChapterMark[],
  instantMs: number,
): ChapterMark | null {
  return nearest(marks, instantMs, ({ startMs }) => startMs) ?? null;
}

/** Whether two instants are at most a distance apart. */
function isWithin(distanceMs: number, a: number, b: number): boolean {
  return Math.abs(a - b) <= distanceMs;
}
