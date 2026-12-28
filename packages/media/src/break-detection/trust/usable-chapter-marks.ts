import type { ChapterMark } from "../../probe/contracts.js";
import type { BreakDetectionFacts } from "../contracts.js";
import {
  CROWDED_MS,
  EVEN_GAP_TOLERANCE_MS,
  LONG_FILE_MS,
  MIN_ALIKE_GAPS,
  MIN_ALIKE_TIME_SHARE,
  MIN_EVEN_MARKS,
  NEAR_MS,
} from "../detection-thresholds.js";
import { isPastIgnoredEdges } from "../ignored-edges.js";

type FileFacts = Pick<BreakDetectionFacts, "durationMs" | "isMovie">;

/**
 * The chapter marks that count as evidence of a pause. Evenly spaced ones were
 * written by a tool that never looked at the show, so none of them do.
 */
export function usableChapterMarks(
  chapters: readonly ChapterMark[],
  facts: FileFacts,
): ChapterMark[] {
  if (areEvenlySpaced(chapters)) return [];
  return chapters.filter(({ startMs }) => isPastIgnoredEdges(startMs, facts));
}

/**
 * Whether a file's own marks give it enough breaks that decoding it can be
 * skipped.
 */
export function hasEnoughChapterMarks(
  chapters: readonly ChapterMark[],
  facts: FileFacts,
): boolean {
  const needed = facts.durationMs < LONG_FILE_MS ? 1 : 2;
  // Crowded marks end up as one break, so they count as one here.
  const breaks = separateStarts(
    usableChapterMarks(chapters, facts),
    CROWDED_MS,
  );
  return breaks.length >= needed;
}

/**
 * Whether most gaps between a file's marks are alike. Not all have to be, since
 * a tool may add marks of its own near the start or end. Every mark in the file
 * is judged, since the ignored ends can hide the pattern.
 */
function areEvenlySpaced(chapters: readonly ChapterMark[]): boolean {
  // Counting marks further apart as one could drop a tool's mark for an extra
  // one beside it, and break up the pattern.
  const starts = separateStarts(chapters, NEAR_MS);
  if (starts.length < MIN_EVEN_MARKS) return false;
  const gaps = starts
    .slice(1)
    .map((startMs, index) => startMs - (starts[index] ?? 0));
  return gaps.some((shortest) => {
    const alike = gaps.filter(
      (gap) => gap >= shortest && gap - shortest <= EVEN_GAP_TOLERANCE_MS,
    );
    return (
      alike.length === gaps.length ||
      (alike.length >= MIN_ALIKE_GAPS &&
        alike.length > gaps.length / 2 &&
        total(alike) >= total(gaps) * MIN_ALIKE_TIME_SHARE)
    );
  });
}

/** When each mark starts, earliest first, with those this close counted once. */
function separateStarts(
  chapters: readonly ChapterMark[],
  withinMs: number,
): number[] {
  const starts: number[] = [];
  for (const { startMs } of chapters.toSorted(
    (a, b) => a.startMs - b.startMs,
  )) {
    if (startMs - (starts.at(-1) ?? -Infinity) > withinMs) {
      starts.push(startMs);
    }
  }
  return starts;
}

/** The time some gaps cover together. */
function total(gaps: readonly number[]): number {
  return gaps.reduce((sum, gap) => sum + gap, 0);
}
