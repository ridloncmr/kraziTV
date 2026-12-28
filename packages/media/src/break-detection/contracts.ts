import type { ChapterMark } from "../probe/contracts.js";

/** What a break scan must know about a file before it decodes anything. */
export interface BreakDetectionFacts {
  durationMs: number;
  hasAudio: boolean;
  /** Movies ignore more at each end than shows do; unknown content is a show. */
  isMovie: boolean;
}

/** One stretch of a file, in whole milliseconds from its start. */
export interface TimeSpan {
  startMs: number;
  endMs: number;
}

/** One stretch of quiet sound. */
export interface Silence extends TimeSpan {
  /** How much of it is near-total silence, the best sign of a real pause. */
  deepMs: number;
}

/** Evidence that a break might fit at one instant, before any trust rule judges it. */
export interface BreakCandidate {
  /** A dark moment if there is one, so the show leaves and returns in the dark. */
  instantMs: number;
  /**
   * How long the picture stays black; zero when only the sound is known to pause. An
   * upper bound when only keyframes were decoded, and a lower one when the
   * black outlasts the stretch decoded.
   */
  blackMs: number;
  /** How long the silence around the instant lasts, or null when there is none. */
  silenceMs: number | null;
}

/** What the owner decided about a file's breaks, which wins over any evidence. */
interface BreakEdits {
  addedMs: readonly number[];
  removedMs: readonly number[];
  /** Keeps the file whole, whatever else was found or added. */
  noBreaks: boolean;
}

/** Everything the trust rules weigh for one file. */
export interface BreakEvidence {
  candidates: readonly BreakCandidate[];
  /** Every mark in the file, usable or not. */
  chapters: readonly ChapterMark[];
  edits: BreakEdits;
}

/** Whether a break may interrupt the show here, or only be offered to the owner. */
export type BreakTrust = "trusted" | "possible";

/** An instant where a break can go, with the evidence that put it there. */
export interface BreakPoint extends BreakCandidate {
  origin: "found" | "chapter" | "owner";
  trust: BreakTrust;
  /** The usable chapter mark near the instant, or null when there is none. */
  chapter: ChapterMark | null;
}
