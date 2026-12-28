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
  /** Always a dark moment, so the show can leave and return in the dark. */
  instantMs: number;
  /**
   * How long the picture stays black. An upper bound when only keyframes were
   * decoded, and a lower one when the black outlasts the stretch decoded.
   */
  blackMs: number;
  /** How long the silence around the instant lasts, or null when there is none. */
  silenceMs: number | null;
}
