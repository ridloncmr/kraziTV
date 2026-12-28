import type { TimeWindow } from "../calendar/contracts.js";

/** How often a channel tries to start a program on the half hour. */
export type ClockAlignment = "every_couple_of_hours" | "every_show" | "never";

/** How much ad time the owner asked for; `ADS_PER_HOUR_MS` holds what each means. */
export type AdAmount = "light" | "normal" | "heavy";

/** One channel's choices on the Breaks tab. */
export interface BreakSettings {
  clockAlignment: ClockAlignment;
  commercialsAir: "during_and_between_shows" | "between_shows_only";
  /** Used only while the clock is on `never`; otherwise the clock sets it. */
  adsInShows: AdAmount;
  adsInMovies: AdAmount;
  movieBreaks: "throughout" | "before_and_after_only";
  longestBreakMinutes: number;
}

/** What break planning knows about a program kraziPlan is about to air. */
export interface UpcomingProgram {
  /** The media's own length, without breaks. */
  durationMs: number;
  /** A movie takes its own ad amount, and its breaks go further apart. */
  isMovie: boolean;
}

/** A trusted instant inside a program where a break can go. */
export interface BreakPoint {
  offsetMs: number;
  /** Black or silence was found there, rather than a chapter mark alone. */
  hasBlackOrSilence: boolean;
}

/** Where one break goes and how long it aims to be, before clips fill it. */
export interface PlannedBreak {
  /** The offset into the program's media, or null for the break after it. */
  offsetMs: number | null;
  /** Zero when only promos, bumpers, or a station ID may air. */
  targetMs: number;
}

/** One clip in a break. */
export interface BreakClip {
  mediaItemId: string;
  kind: "commercial" | "filler" | "promo" | "bumper" | "station_id";
  durationMs: number;
}

/** A break with its clips chosen. It lasts exactly as long as they do. */
export interface FilledBreak {
  /** The offset into the program's media, or null for the break after it. */
  offsetMs: number | null;
  /** In the order they air. */
  clips: readonly BreakClip[];
}

/** A clip one of the channel's buckets can air. */
export interface BucketClip {
  mediaItemId: string;
  durationMs: number;
  /** Local hours it may air in, any one of them enough; null means any time. */
  hours: readonly TimeWindow[] | null;
}

/** A bumper, which leads into a break, back from one, or serves both. */
export interface BumperClip extends BucketClip {
  /** Null means either way. */
  direction: "out" | "in" | null;
}

/** What one channel may air in its breaks. An empty bucket is off. */
export interface ChannelBuckets {
  commercials: readonly BucketClip[];
  filler: readonly BucketClip[];
  promos: readonly BucketClip[];
  bumpers: readonly BumperClip[];
  stationIds: readonly BucketClip[];
}
