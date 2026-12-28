/** `GET` and `PUT /settings/quick-look`: whether kraziTV looks for new files every day. */
export interface QuickLookReport {
  enabled: boolean;
  /** A look runs now; one waits minutes for a drive that does not answer. */
  looking: boolean;
}
