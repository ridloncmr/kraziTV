/** What the last look at one root found waiting for a scan. */
export interface WaitingFiles {
  newCount: number;
  changedCount: number;
  /** When that look at the root ended. */
  lookedAt: number;
}

/** The daily look as Account Settings shows it. */
export interface QuickLookReport {
  enabled: boolean;
  /** True while a pass runs. */
  looking: boolean;
}
