// Wire shape of a catalog scan job's status.
interface ScanSummary {
  discoveredCount: number;
  /** New or changed files a `new_files` job left, since they may still be copying. */
  recentCount: number;
  probedCount: number;
  probeFailedCount: number;
  missingCount: number;
  /** This scan's TMDB lookups by outcome, counted in items. */
  matchedCount: number;
  ambiguousCount: number;
  unmatchedCount: number;
  lookupErrorCount: number;
  /** Files of this scan that kraziTV will look for breaks in next by itself. */
  breakCheckCount: number;
  /** The file extensions the server's discovery accepts, such as `.mkv`. */
  supportedExtensions: string[];
}
/** One scan job's status; every scan dialog state derives from it. */
export interface ScanStatus {
  id: string;
  rootId: string;
  /**
   * A `new_files` job reads only new and changed files. A `retry` repeats
   * TMDB lookups only, so it never discovers or probes.
   */
  kind: "scan" | "new_files" | "retry";
  phase:
    | "discovering"
    | "probing"
    | "enriching"
    | "committing"
    | "completed"
    | "failed"
    | "cancelled";
  startedAt: string;
  finishedAt: string | null;
  /** Files found; a `new_files` job counts only the new and changed ones. */
  discoveredCount: number;
  /** New or changed files a `new_files` job left, since they may still be copying. */
  recentCount: number;
  settledCount: number;
  probeFailedCount: number;
  currentPath: string | null;
  /** Items the scan looks up on TMDB; zero when it looked nothing up. */
  lookupCount: number;
  lookedUpCount: number;
  /** The most recently looked-up title; null outside `enriching`. */
  currentTitle: string | null;
  cancelRequested: boolean;
  /** Non-null only when phase is `completed`. */
  summary: ScanSummary | null;
  /** Non-null only when phase is `failed`. */
  error: { code: string; message: string } | null;
}
