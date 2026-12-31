import type { MediaItem } from "./media.js";

/**
 * What finding breaks is doing as a whole. A pause is reported even with
 * nothing left, or the owner could not end it. `measuring_loudness` is when only
 * clips are worked on, which no count includes; files may be in line behind them.
 */
type BreakScanState =
  | "running"
  | "measuring_loudness"
  | "waiting_for_media_scan"
  | "paused"
  | "caught_up"
  | "nothing_to_check";

/** `GET /break-scan`: how far finding breaks is, and how long is left. */
export interface BreakScanStatus {
  state: BreakScanState;
  /**
   * Whether FFmpeg has started on a file nobody asked for since the server
   * started. Whatever is left then starts again by itself.
   */
  hasStartedUnasked: boolean;
  /**
   * Whether FFmpeg did not work when last tried. Files then stay in line
   * until it can; it says nothing once none are left.
   */
  cannotUseFfmpeg: boolean;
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

/** Which way the last check failed; `file_changed` is a file replaced since the last media scan. */
type BreakFailureKind =
  "file_changed" | "unreadable" | "took_too_long" | "other";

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
  /** Null once a media scan has read another version of the file; so is `failureReason`. */
  failureKind: BreakFailureKind | null;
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

/** An instant where a break can go. */
export interface BreakPoint {
  /** From the start of the file, as every time inside a file is. */
  instantMs: number;
  /** How long the picture stays black there; zero when it is not known to. */
  blackMs: number;
  /** `owner` is one the owner added, moved, or accepted. */
  origin: "found" | "chapter" | "owner";
  /** A `possible` one is never used unless the owner accepts it. */
  trust: "trusted" | "possible";
}

/** `GET /media-items/:id/breaks`, and the answer to every edit of them. */
export interface ItemBreaks extends Pick<
  ListedBreakFile,
  | "usesChapterMarks"
  | "isChecked"
  | "noBreaks"
  | "isEdited"
  | "isFileChanged"
  | "finishedAt"
  | "failureKind"
  | "failureReason"
> {
  /**
   * Whether a check of it is due or under way. `waiting` lasts a whole pause for
   * a file that was only moved up in line.
   */
  request: "waiting" | "checking" | null;
  /** Whether a waiting file waits for FFmpeg to work; never during a media scan. */
  cannotUseFfmpeg: boolean;
  /**
   * Whether the last media scan could find and read the file. Until another one
   * does, it is not checked, and asking for that is refused.
   */
  isAvailable: boolean;
  /**
   * Whether it waits because a check last could not find or read it, as when its
   * drive is unplugged; kraziTV looks again by itself. Never during a media scan.
   */
  isOutOfReach: boolean;
  /** How long the file is now, or null when no scan could tell. */
  durationMs: number | null;
  /** In file order. */
  breakPoints: BreakPoint[];
}

/**
 * One change to a file's breaks. Accepting a possible one is adding a break at
 * its instant.
 */
export type BreakEdit =
  | { kind: "add" | "remove"; instantMs: number }
  | { kind: "move"; fromMs: number; toMs: number }
  | { kind: "keep_whole"; keepWhole: boolean }
  | { kind: "undo_all" };

/**
 * The files `POST /break-scan/requests` asks to have checked in one go. Of
 * whatever is named, only shows are.
 */
export type AskedFiles =
  /** Checked even if they were before, or use their chapter marks. */
  | { kind: "items"; mediaItemIds: readonly string[] }
  /** Any other kind leaves out files already checked. */
  | { kind: "media_root"; mediaRootId: string }
  /** Every level below the folder. */
  | { kind: "folder"; folderRootId: string; folderPath: string }
  | { kind: "collection"; mediaCollectionId: string }
  | { kind: "library" };

/** What `POST /break-scan/requests/preview` counts before the owner asks. */
export interface AskedFilesCount {
  /** How many are asked for without those that use their chapter marks. */
  fileCount: number;
  /** How many more are asked for with those included. */
  chapterMarkFileCount: number;
  /**
   * How many of `fileCount` have chapters nobody has read yet, so
   * `chapterMarkFileCount` is only the least it can be.
   */
  unreadChapterFileCount: number;
}
