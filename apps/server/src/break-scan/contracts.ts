import type {
  BreakDetection,
  BreakDetectionFacts,
  BreakPoint,
  BreakPointEdit,
  FileState,
} from "@krazitv/media";

/** One file to check, as the catalog described it when the check started. */
export interface BreakCheckTarget {
  mediaItemId: string;
  mediaRootId: string;
  mediaRootPath: string;
  path: string;
  facts: BreakDetectionFacts;
  /**
   * The cataloged size and time, stored with the result so a later change can
   * be noticed. While the catalog knows none, what the check read is stored.
   */
  fileSize: number | null;
  fileModifiedAt: number | null;
  /**
   * Whether the owner wants it decoded even when its chapter marks turn out to
   * be breaks enough. Any other file is then skipped, one moved to the front too.
   */
  includesChapterMarks: boolean;
  /** Whether the owner asked for it in a way that a pause does not hold up. */
  runsWhilePaused: boolean;
  /** Whether the owner asked for it at all, or kraziTV chose it itself. */
  isRequested: boolean;
  /** Whether no scan has read its chapters, so they are read before a check. */
  hasUnreadChapters: boolean;
  /** Whether only its loudness is wanted, as a clip's is, and no break point. */
  isLoudnessOnly: boolean;
}

/**
 * How one check of a file ended. `file_changed` is a file that was not, or did
 * not stay, the one the catalog describes, so nothing was found in that one.
 * `stamp` is what the disk said of the file before it was opened, and `found`
 * whatever the check looked for.
 */
export type BreakCheckOutcome<Found = BreakDetection> = {
  stamp: FileState["stamp"];
} & (
  | { kind: "found"; found: Found }
  | { kind: "failed"; reason: string; error: unknown }
  | { kind: "file_changed" }
);

/** What is stored about one media item's breaks, with trust worked out as it is read. */
export interface StoredItemBreaks {
  mediaRootId: string;
  /**
   * Whether the last media scan could find and read the file. Until another one
   * does, no check looks for it and none can be asked for.
   */
  isAvailable: boolean;
  state: "unchecked" | "checked" | "failed";
  /** When the last check ended, whether or not it failed. */
  finishedAt: number | null;
  /** Why it failed, unless another version of the file was cataloged since. */
  failureReason: string | null;
  /**
   * Whether a check the owner asked for is due; false between a failure and its
   * retry, or until a file that changed is looked at again or cataloged anew,
   * and once its own marks are enough for a request that does not include such
   * files, or for a file that is no show, which ends undone at its turn.
   */
  isRequested: boolean;
  /** Whether the owner keeps the file whole, which leaves it no break points. */
  noBreaks: boolean;
  /** Whether the owner changed anything about its breaks. */
  isEdited: boolean;
  /**
   * Whether the file changed after the owner last edited its break points, so
   * a different cut may have moved them.
   */
  isFileChanged: boolean;
  /**
   * Whether its chapter marks are breaks enough that kraziTV never checks it
   * unasked. False once a check of this version of the file has succeeded,
   * since what it found counts too.
   */
  usesChapterMarks: boolean;
  /**
   * Whether a check of this version of the file has succeeded. Unlike `state`,
   * it stays true when a later check fails, and is false once the file changed.
   */
  isChecked: boolean;
  /** How long the file is, or null for one never probed. */
  durationMs: number | null;
  /** In file order; includes chapter marks even before the first check. */
  breakPoints: BreakPoint[];
}

/** What a list or filter of many media items needs to know of each one's breaks. */
export interface BreakSummary extends Pick<
  StoredItemBreaks,
  "usesChapterMarks" | "isChecked"
> {
  /** Break points good enough to use, the owner's edits included. */
  trustedCount: number;
}

/** One media item's breaks, and whether a check of it is due or under way. */
export interface ItemBreaks extends Omit<
  StoredItemBreaks,
  "mediaRootId" | "isRequested"
> {
  request: "waiting" | "checking" | null;
  /**
   * Whether FFmpeg is what keeps it waiting, as `BreakScanProgress` says. False
   * during a media scan, which holds it up either way, and nothing tries FFmpeg.
   */
  cannotUseFfmpeg: boolean;
  /**
   * Whether a check last found the file not on the disk, or its media root
   * unreadable, so it waits until a check by itself or one asked for finds it. False during a media scan, as `cannotUseFfmpeg` is:
   * a drive may be back by then, and nothing looks before the scan ends.
   */
  isOutOfReach: boolean;
}

/** The files a media scan of one root read, by when it cataloged them. */
export interface ScannedFiles {
  mediaRootId: string;
  scannedAt: number;
}

/** One file waiting to be checked, and when it next starts airing, if it does. */
export interface FileLeft {
  mediaItemId: string;
  nextAirsAt: number | null;
}

/** One file whose loudness is wanted, and the media root it needs. */
export interface UnmeasuredFile {
  mediaItemId: string;
  mediaRootId: string;
}

/** Whether measuring may go on; `not_found` is a file removed since it was chosen. */
export type MeasuringStart = "started" | "given_up" | "not_found";

/** What only the running service knows of its work. */
export interface BreakScanProgress {
  isPaused: boolean;
  /**
   * Whether FFmpeg has started on a file the owner did not ask for since the
   * server did. It is not stored: whatever is left starts again after a restart.
   */
  hasStartedUnasked: boolean;
  /**
   * Whether FFmpeg did not work when last tried, as when it is missing or
   * damaged, and has not been seen to start since. Nothing can be checked then,
   * and the files wait without using up a try.
   */
  cannotUseFfmpeg: boolean;
  /** Whether a media scan is running, which no check starts beside. */
  isScanning: boolean;
  /** How many files may be checked at once now, fewer while a channel is on the air. */
  maxRunning: number;
  /**
   * When each check for breaks under way started, by media item, oldest first.
   * Measuring a clip's loudness takes a place too, but is not in here.
   */
  running: ReadonlyMap<string, number>;
  /**
   * Whether a file is being measured, or waits only for its turn, a media scan
   * or FFmpeg. Nothing says how many, since their loudness is all that is wanted
   * of them; a show in a bucket may be due a check for breaks besides.
   */
  hasLoudnessLeft: boolean;
  /** Whether one of them is being measured now, which a media scan does not stop. */
  isMeasuringLoudness: boolean;
  /** Files a check did not find on the disk, passed over for up to an hour. */
  missingIds: ReadonlySet<string>;
  /** Media roots that could not be read, whose files are passed over too. */
  unreadableRootIds: readonly string[];
}

/**
 * Hears of changes to what there is to check, so that whoever reports on the
 * whole library need not read it again to notice one. Called as a change is
 * stored or just after, and must not wait for anything.
 */
export interface BreakScanWatcher {
  /** One item's check ended, or the owner edited its breaks. */
  itemChanged(mediaItemId: string): void;
  /** What is to be checked, or its order, may have changed for any item. */
  allChanged(): void;
}

/**
 * `unavailable` is a cataloged item whose file the last scan could not read.
 * `not_a_show` is a clip or an infomercial, which nothing airs inside of.
 */
export type BreakCheckRequest =
  "requested" | "not_found" | "unavailable" | "not_a_show";

/**
 * `not_waiting` is a file kraziTV has no check to make of, asked for or unasked,
 * so there is nothing to move up.
 */
export type CheckNextRequest = BreakCheckRequest | "not_waiting";

/** The files the owner asks to have checked in one go. */
export type AskedFiles =
  /** Files picked one by one, checked even if they were before or use their marks. */
  | { kind: "items"; mediaItemIds: readonly string[] }
  | { kind: "media_root"; mediaRootId: string }
  /** Every level below the folder, which is named as a catalog filter names one. */
  | { kind: "folder"; folderRootId: string; folderPath: string }
  | { kind: "collection"; mediaCollectionId: string }
  | { kind: "library" };

export type AskedFilesRefusal =
  | { kind: "unknown_media_items"; mediaItemIds: string[] }
  | { kind: "media_root_not_found"; mediaRootId: string }
  /** The folder holds no cataloged file, or is not in its media root. */
  | { kind: "folder_not_found"; mediaRootId: string; path: string }
  | { kind: "collection_not_found"; mediaCollectionId: string };

/**
 * How many files asking for some comes to. Whether a file is already waiting
 * makes no difference; those the last scan could not read do not count, nor
 * does anything but a show.
 */
export interface AskedFilesCount {
  /** Asked for even without those whose own chapter marks are enough. */
  fileCount: number;
  /** How many more are asked for with those included; none of picked files. */
  chapterMarkFileCount: number;
  /**
   * How many of `fileCount` have chapters nobody has read yet. Any of them may
   * turn out to use its marks, so `chapterMarkFileCount` is the least it can be.
   */
  unreadChapterFileCount: number;
}

/** One change the owner makes to a file's breaks. */
export type BreakEdit =
  | BreakPointEdit
  /** Keeps the file whole, or stops doing so; the owner's break points stay stored. */
  | { kind: "keep_whole"; keepWhole: boolean }
  | { kind: "undo_all" };

/** `unavailable` is a file never probed, so no instant is known to be inside it. */
export type BreakEditResult =
  | { kind: "edited" }
  | { kind: "not_found" }
  | { kind: "unavailable" }
  | { kind: "past_end"; durationMs: number };
