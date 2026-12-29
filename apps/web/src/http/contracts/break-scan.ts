import type { MediaItem } from "./media.js";

/**
 * What finding breaks is doing as a whole. A pause is reported even with
 * nothing left, or the owner could not end it.
 */
type BreakScanState =
  | "running"
  | "waiting_for_media_scan"
  | "paused"
  | "caught_up"
  | "nothing_to_check";

/** `GET /break-scan`: how far finding breaks is, and how long is left. */
export interface BreakScanStatus {
  state: BreakScanState;
  /**
   * Whether kraziTV has started a check nobody asked for since the server
   * started. Whatever is left then starts again by itself.
   */
  hasStartedUnasked: boolean;
  /** The shows of channels with commercials that checking would still help. */
  uncheckedShows: {
    count: number;
    /** The channel's number when only one has commercials, else null. */
    channelNumber: string | null;
  };
  /** How many files each of Break Finder's lists holds. */
  counts: { checking: number; upNext: number; checked: number; failed: number };
  /**
   * Files that wait for something other than their turn. One checked before is
   * in `counts.checked` too, so the two are never added up.
   */
  waiting: {
    /** Failed once, and is tried again later. */
    forRetry: number;
    /** Not on the disk, or its media root cannot be read. */
    forFile: number;
  };
  /** Files checked or in line; those that wait or could not be checked are left out. */
  totalCount: number;
  lastFinishedAt: string | null;
  /** Null until enough files have finished to tell; so is `allMsLeft`. */
  nextDayMsLeft: number | null;
  allMsLeft: number | null;
}

/** One of Break Finder's lists. No file is in two of them. */
export type BreakFileList = "checking" | "up_next" | "checked" | "failed";

/**
 * What narrows the checked files. `uses_chapter_marks` and `edited` also find
 * files that were never checked.
 */
export type CheckedFilter =
  "has_breaks" | "none_found" | "uses_chapter_marks" | "edited";

/** One row of a list. */
export interface ListedBreakFile {
  mediaItem: MediaItem;
  /** The breaks kraziTV can use, the owner's changes included. */
  breakCount: number;
  usesChapterMarks: boolean;
  /** Whether a check of the file as it is now has succeeded, whatever came later. */
  isChecked: boolean;
  /** Whether a check the owner asked for is due, also when nothing can start it yet. */
  isRequested: boolean;
  /** Whether the owner keeps the file whole. */
  noBreaks: boolean;
  isEdited: boolean;
  /** The file changed after the owner edited its breaks. */
  isFileChanged: boolean;
  /** When the last check ended, whether or not it failed. */
  finishedAt: string | null;
  /** Which way the last check failed; `file_changed` is a file replaced since the last media scan. */
  failureKind: "file_changed" | "unreadable" | "took_too_long" | "other" | null;
  /** The stored text of the failure, which may be FFmpeg's own. */
  failureReason: string | null;
  /** How long its check has been going, or null when none is. */
  runningMs: number | null;
  nextAiring: {
    startsAt: string;
    channel: { id: string; number: string; name: string };
  } | null;
}

/** `GET /break-scan/files`: one page of a list. */
export interface BreakFilePage {
  items: ListedBreakFile[];
  /** How many files the search and filter keep. */
  total: number;
}
