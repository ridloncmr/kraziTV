/** Evidence that a break might fit at one instant of a media item. */
export interface MediaBreakCandidateTable {
  media_item_id: string;
  /** Its place in file order, since nothing stops two sharing an instant. */
  position: number;
  /** Whole milliseconds from the start of the file, as are the lengths. */
  instant_ms: number;
  /** 0 when only the sound pauses. */
  black_ms: number;
  /** Null when there is no silence. */
  silence_ms: number | null;
}
