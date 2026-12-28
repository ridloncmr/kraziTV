import type {
  BreakDetection,
  BreakDetectionFacts,
  BreakPoint,
} from "@krazitv/media";

/** One file to check, as the catalog described it when the check started. */
export interface BreakCheckTarget {
  mediaItemId: string;
  mediaRootId: string;
  path: string;
  facts: BreakDetectionFacts;
  /** The cataloged size and time, stored with the result so a later change can be noticed. */
  fileSize: number | null;
  fileModifiedAt: number | null;
}

/**
 * How one check of a file ended. `file_changed` is a file that was replaced,
 * deleted, or unreadable during it, so nothing found belongs to one file.
 */
export type BreakCheckOutcome =
  | { kind: "found"; found: BreakDetection }
  | { kind: "failed"; reason: string; error: unknown }
  | { kind: "file_changed" };

/** What is stored about one media item's breaks, with trust worked out as it is read. */
export interface StoredItemBreaks {
  state: "unchecked" | "checked" | "failed";
  /** When the last check ended, whether or not it failed. */
  finishedAt: number | null;
  failureReason: string | null;
  isRequested: boolean;
  /** In file order; includes chapter marks even before the first check. */
  breakPoints: BreakPoint[];
}

/** One media item's breaks, and whether a check of it is due or under way. */
export interface ItemBreaks extends Omit<StoredItemBreaks, "isRequested"> {
  request: "waiting" | "checking" | null;
}

/** `unavailable` is a cataloged item whose file the last scan could not read. */
export type BreakCheckRequest = "requested" | "not_found" | "unavailable";
