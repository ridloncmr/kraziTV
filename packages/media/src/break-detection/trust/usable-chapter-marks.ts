import type { ChapterMark } from "../../probe/contracts.js";
import type { BreakDetectionFacts } from "../contracts.js";
import {
  CROWDED_MS,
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

/**
 * Whether a file's own marks give it enough breaks that decoding it can be
 * skipped. Crowded marks end up as one break, so they count as one here.
 */
export function hasEnoughChapterMarks(
  chapters: readonly ChapterMark[],
  facts: FileFacts,
): boolean {
  const needed = facts.durationMs < LONG_FILE_MS ? 1 : 2;
  let breaks = 0;
  let latestMs = -Infinity;
  for (const startMs of startsInOrder(usableChapterMarks(chapters, facts))) {
    if (startMs - latestMs <= CROWDED_MS) continue;
    breaks += 1;
    latestMs = startMs;
  }
  return breaks >= needed;
}

/**
 * Judges every mark in the file, since the ignored ends can hide the pattern.
 * A tool may add a last mark near the end of the file, after a shorter gap.
 */
function areEvenlySpaced(chapters: readonly ChapterMark[]): boolean {
  if (chapters.length < MIN_EVEN_MARKS) return false;
  const starts = startsInOrder(chapters);
  const gaps = starts
    .slice(1)
    .map((startMs, index) => startMs - (starts[index] ?? 0));
  const earlier = gaps.slice(0, -1);
  const isLastShorter = (gaps.at(-1) ?? 0) < Math.min(...earlier);
  // One gap alone shows no pattern, so the last is left out only beside two.
  const judged =
    isLastShorter && earlier.length >= MIN_EVEN_MARKS - 1 ? earlier : gaps;
  return Math.max(...judged) - Math.min(...judged) <= EVEN_GAP_TOLERANCE_MS;
}

/** When each mark starts, earliest first, since a file may list them in any order. */
function startsInOrder(chapters: readonly ChapterMark[]): number[] {
  return chapters.map(({ startMs }) => startMs).sort((a, b) => a - b);
}
