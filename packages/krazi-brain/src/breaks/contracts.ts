import type { TimeWindow } from "../calendar/contracts.js";
import type { HeldPromoClip } from "../promos/contracts.js";
import type { ShuffleProgress } from "./clips/shuffle-cycle.js";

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
  /**
   * True on a program the infomercial window airs: its break lines up as on
   * `every_show`, whatever the setting, unless that is `never`.
   */
  isInfomercial?: boolean;
  /**
   * The last instant it can start before something else would be chosen in its
   * place. Only a reservation near enough to plan for uses it.
   */
  latestStartsAt?: number;
}

/** A trusted instant inside a program where a break can go. */
export interface BreakPoint {
  offsetMs: number;
  /**
   * The best reason to trust it. The owner's own choice beats black or silence
   * found there, which beats a chapter mark alone.
   */
  evidence: "owner" | "black_or_silence" | "chapter_mark";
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
  /** In the order they air. At most one is a held spot. */
  clips: readonly (BreakClip | HeldPromoClip)[];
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
  /**
   * The programs it is made for, as one naming the show coming back is: those
   * of one series, or with a null key those of none. Absent means every one.
   */
  madeFor?: { seriesKey: string | null };
}

/** What one channel may air in its breaks. An empty bucket is off. */
export interface ChannelBuckets {
  commercials: readonly BucketClip[];
  filler: readonly BucketClip[];
  promos: readonly BucketClip[];
  bumpers: readonly BumperClip[];
  stationIds: readonly BucketClip[];
}

/** What a channel that makes its own promos may hold a spot for. */
export interface GeneratedPromos {
  /** Local hours a break must start in to hold one; null means any time. */
  hours: BucketClip["hours"];
  /**
   * The lineup's shows a promo may advertise, by show key. Leave out shows that
   * air only under a rule, and those with no file a promo can use (playable,
   * with a picture, and at least 2 minutes long), or a spot could be held that
   * nothing can fill.
   */
  promotableShowKeys: ReadonlySet<string>;
}

/** What one break hands to the next. */
export interface ClipProgress {
  /**
   * Every clip of the last break that aired any, whichever bucket it came
   * from. It is kept once, not by shuffle: a shuffle that sits out for many
   * breaks would go on naming clips from one long past, and hold them back in
   * every other bucket they are in. A held spot names nothing, so a break with
   * nothing else leaves this empty while the shuffles keep their progress.
   */
  lastBreakMediaItemIds: readonly string[];
  /**
   * How far each shuffle has played, by cycle key. A bucket has one key,
   * except bumpers, which have one for each direction, and one more for each
   * series with a bumper of its own. A key that is absent has not started.
   */
  shuffles: Readonly<Record<string, ShuffleProgress>>;
}

/** Everything breaks are planned from besides the programs themselves. */
export interface BreakInputs {
  settings: BreakSettings;
  /**
   * What may air. Pass the same arrays for a whole run, because the shuffles
   * keep each array's sorted orders.
   */
  buckets: ChannelBuckets;
  /** The clip progress the entry before this run carries. */
  progress: ClipProgress;
  /** When the program before this run ended, without the break after it; null when there is none. */
  previousProgramEndsAt: number | null;
  /** Trusted points by media item. An item not checked yet is simply absent. */
  breakPoints: ReadonlyMap<string, readonly BreakPoint[]>;
  /** The media items that are movies. */
  movieIds: ReadonlySet<string>;
  /**
   * The series each media item belongs to, as `seriesKey` names it. An item of
   * none is simply absent; without the map, no program has a series.
   */
  seriesKeys?: ReadonlyMap<string, string>;
  /** Absent means the channel makes no promos of its own. */
  generatedPromos?: GeneratedPromos;
  /**
   * The show of every program that can air outside a reservation, by media item,
   * whether or not it is promotable. Keys are opaque here: programs with equal
   * ones are the same show. A program missing from it holds no spot, because a
   * promo there might advertise the show it interrupts.
   */
  showKeys?: ReadonlyMap<string, string>;
}
