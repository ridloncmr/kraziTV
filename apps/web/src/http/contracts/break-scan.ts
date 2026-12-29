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
