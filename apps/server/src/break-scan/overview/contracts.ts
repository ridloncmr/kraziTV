import type { BreaksFilter, MediaItem } from "../../media-items/contracts.js";
import type { BreakSummary, StoredItemBreaks } from "../contracts.js";

/** When and where a file next starts airing. */
export interface NextAiring {
  startsAt: number;
  channel: { id: string; number: string; name: string };
}

/** What Break Finder needs to know of one available file, wherever it is listed. */
export interface FileReport
  extends
    BreakSummary,
    Pick<
      StoredItemBreaks,
      | "isRequested"
      | "isEdited"
      | "isFileChanged"
      | "noBreaks"
      | "finishedAt"
      | "failureReason"
    > {
  mediaItemId: string;
  durationMs: number;
  isMovie: boolean;
  /** Whether it is due a check unasked, if a channel with commercials plays it. */
  isDue: boolean;
  /** Whether it could not be checked and is left alone. */
  isGivenUp: boolean;
  /** How long the last check that succeeded took. */
  tookMs: number | null;
}

/** Every available file as last read, and what decides the order of the work. */
export interface LibrarySurvey {
  /** In the order Media Library lists them. */
  files: Map<string, FileReport>;
  /** Everything asked for, waiting or not, in the order of its turns. */
  requestedIds: string[];
  /** What kraziTV chose itself, in the order to check it. */
  leftIds: string[];
  /** By media item. */
  airings: Map<string, NextAiring>;
  /** Whether any channel has its shows checked without the owner asking. */
  hasChannels: boolean;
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
 * with nothing left to check could not end one.
 */
export type OverviewState =
  | "running"
  | "waiting_for_media_scan"
  | "paused"
  | "caught_up"
  | "nothing_to_check";

/** What Break Finder shows above its lists. */
export interface BreakScanStatus {
  state: OverviewState;
  /** How many files each list holds, before any search or filter. */
  counts: Record<FileList, number>;
  /**
   * How many files are to be checked or were. Files that could not be are left
   * out, so that the rest can come to an end.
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
