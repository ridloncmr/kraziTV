import type { BreaksFilter, MediaItem } from "../../media-items/contracts.js";
import type { BreakSummary, StoredItemBreaks } from "../contracts.js";

/** When and where a file next starts airing. */
export interface NextAiring {
  startsAt: number;
  channel: { id: string; number: string; name: string };
}

/** What Break Finder needs to know of one file, wherever it is listed. */
export interface FileReport
  extends
    BreakSummary,
    Pick<
      StoredItemBreaks,
      "isRequested" | "isEdited" | "isFileChanged" | "noBreaks" | "finishedAt"
    > {
  mediaItemId: string;
  mediaRootId: string;
  /** Zero when a media scan during its check could not read the length. */
  durationMs: number;
  isMovie: boolean;
  /** Whether it is due a check unasked, if a channel with commercials plays it. */
  isDue: boolean;
  /** Why its last check failed, unless another version was cataloged since. */
  failureReason: string | null;
  /** Whether it could not be checked and is left alone. */
  isGivenUp: boolean;
  /** Whether it failed once, and one more try is coming that someone may want. */
  hasRetryComing: boolean;
  /** How long the last check that succeeded took. */
  tookMs: number | null;
}

/**
 * Every available show, and any file being checked, as last read, and what was
 * asked for. What kraziTV chose itself is not here: the running service keeps
 * that order.
 */
export interface LibrarySurvey {
  /** In the order Media Library lists them. */
  files: Map<string, FileReport>;
  /** Everything asked for, waiting or not, in the order of its turns. */
  requestedIds: string[];
  /** Everything a channel with commercials can air. */
  showIds: ReadonlySet<string>;
  /** By media item. */
  airings: Map<string, NextAiring>;
  /** The numbers of the channels whose airtimes decide what is checked first, by ID. */
  decidingChannels: ReadonlyMap<string, string>;
  /** When a program that someone asked about starts, and airs later next. */
  changesAt: number;
}

/** Break Finder's four tabs. No file is in two of them. */
export type FileList = "checking" | "up_next" | "checked" | "failed";

/**
 * What narrows the checked files. `uses_chapter_marks` and `edited` also find
 * files that were never checked, which no other choice lists.
 */
export type CheckedFilter = Exclude<BreaksFilter, "not_checked"> | "edited";

/**
 * What the work as a whole is doing. A pause outranks everything, or an owner
 * with nothing left to check could not end one. Files that wait for a retry or
 * for the disk do not make it running, since nothing is being checked.
 * `measuring_loudness` is when clips are measured, or are to be, and no file is
 * checked for breaks, though some may be in line behind them.
 */
export type OverviewState =
  | "running"
  | "measuring_loudness"
  | "waiting_for_media_scan"
  | "paused"
  | "caught_up"
  | "nothing_to_check";

/** How many files no check can start for now, by what they wait for. */
export interface WaitingCounts {
  /** The hour before the retry of a file that failed once. */
  forRetry: number;
  /** The file itself: it is not on the disk, or its media root cannot be read. */
  forFile: number;
}

/** The shows of channels with commercials that a check would still help. */
interface UncheckedShows {
  count: number;
  /** The channel's number when only one channel has commercials, else null. */
  channelNumber: string | null;
}

/** What Break Finder shows above its lists, and what the tray reminds of. */
export interface BreakScanStatus {
  state: OverviewState;
  /** Whether FFmpeg has started on a file nobody asked for since the server did. */
  hasStartedUnasked: boolean;
  /** Whether FFmpeg did not work when last tried, so no file is checked. */
  cannotUseFfmpeg: boolean;
  uncheckedShows: UncheckedShows;
  /** How many files each list holds, before any search or filter. */
  counts: Record<FileList, number>;
  /**
   * How many files wait for something other than their turn, which no list says.
   * One checked before is still under the checked files too.
   */
  waiting: WaitingCounts;
  /**
   * How many files are to be checked or were. Files that could not be, or that
   * wait for something else, are left out, so that the rest can come to an end.
   */
  totalCount: number;
  lastFinishedAt: number | null;
  /**
   * How long until every file airing in the next 24 hours has been checked, and
   * until all have; both null until enough have finished to tell.
   */
  nextDayMsLeft: number | null;
  allMsLeft: number | null;
}

/** One row of a list. */
export interface ListedFile extends Pick<
  FileReport,
  | "trustedCount"
  | "usesChapterMarks"
  | "isChecked"
  | "isRequested"
  | "isEdited"
  | "isFileChanged"
  | "noBreaks"
  | "finishedAt"
  | "failureReason"
> {
  item: MediaItem;
  /** How long its check has been going, or null when none is. */
  runningMs: number | null;
  nextAiring: NextAiring | null;
}
