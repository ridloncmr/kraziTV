import type { ChapterMark } from "../../probe/contracts.js";
import type { BreakDetectionFacts } from "../contracts.js";
import {
  EVEN_GAP_TOLERANCE_MS,
  LONG_FILE_MS,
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

/** Whether a file's own marks give it enough breaks that decoding it can be skipped. */
export function hasEnoughChapterMarks(
  chapters: readonly ChapterMark[],
  facts: FileFacts,
): boolean {
  const needed = facts.durationMs < LONG_FILE_MS ? 1 : 2;
  return usableChapterMarks(chapters, facts).length >= needed;
}

/** Judges every mark in the file, since the ignored ends can hide the pattern. */
function areEvenlySpaced(chapters: readonly ChapterMark[]): boolean {
  if (chapters.length < MIN_EVEN_MARKS) return false;
  const starts = chapters.map(({ startMs }) => startMs).sort((a, b) => a - b);
  const gaps = starts
    .slice(1)
    .map((startMs, index) => startMs - (starts[index] ?? 0));
  return Math.max(...gaps) - Math.min(...gaps) <= EVEN_GAP_TOLERANCE_MS;
}
