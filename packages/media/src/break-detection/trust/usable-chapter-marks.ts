import type { ChapterMark } from "../../probe/contracts.js";
import type { BreakDetectionFacts } from "../contracts.js";
import {
  CROWDED_MS,
  EVEN_GAP_TOLERANCE_MS,
  LONG_FILE_MS,
  MIN_ALIKE_GAPS,
  MIN_EVEN_MARKS,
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
  return separateStarts(usableChapterMarks(chapters, facts)).length >= needed;
}

/**
 * Whether most gaps between a file's marks are alike. Not all have to be, since
 * a tool may add marks of its own near the start or end. Every mark in the file
 * is judged, since the ignored ends can hide the pattern.
 */
function areEvenlySpaced(chapters: readonly ChapterMark[]): boolean {
  const starts = separateStarts(chapters);
  if (starts.length < MIN_EVEN_MARKS) return false;
  const gaps = starts
    .slice(1)
    .map((startMs, index) => startMs - (starts[index] ?? 0));
  // The largest group of gaps that are all within the tolerance of each other.
  const alike = Math.max(
    ...gaps.map(
      (shortest) =>
        gaps.filter(
          (gap) => gap >= shortest && gap - shortest <= EVEN_GAP_TOLERANCE_MS,
        ).length,
    ),
  );
  return (
    alike === gaps.length ||
    (alike >= MIN_ALIKE_GAPS && alike > gaps.length / 2)
  );
}

/**
 * When each mark starts, earliest first, with crowded ones counted once. They
 * end up as one break, and a file that marks each pause twice would otherwise
 * look even, because half its gaps are about nothing.
 */
function separateStarts(chapters: readonly ChapterMark[]): number[] {
  const starts: number[] = [];
  for (const { startMs } of chapters.toSorted(
    (a, b) => a.startMs - b.startMs,
  )) {
    if (startMs - (starts.at(-1) ?? -Infinity) > CROWDED_MS) {
      starts.push(startMs);
    }
  }
  return starts;
}
