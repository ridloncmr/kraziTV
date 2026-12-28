/** What waits on one root for a scan, as the last look or scan left it. */
export interface WaitingFiles {
  newCount: number;
  changedCount: number;
  /** When that look ended, or the completed scan that left nothing waiting. */
  lookedAt: number;
}

/** The daily look as Account Settings shows it. */
export interface QuickLookReport {
  enabled: boolean;
  /** True while a pass runs. */
  looking: boolean;
}
