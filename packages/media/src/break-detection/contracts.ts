/** What a break scan must know about a file before it decodes anything. */
export interface BreakDetectionFacts {
  durationMs: number;
  hasAudio: boolean;
  /** Movies ignore more at each end than shows do; unknown content is a show. */
  isMovie: boolean;
}

/** One stretch of quiet sound, in whole milliseconds from the file's start. */
export interface Silence {
  startMs: number;
  endMs: number;
  /** How much of it is near-total silence, the best sign of a real pause. */
  deepMs: number;
}
