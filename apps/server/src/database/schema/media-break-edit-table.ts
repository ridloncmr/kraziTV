/** One instant of a media item where the owner settled whether a break goes. */
export interface MediaBreakEditTable {
  media_item_id: string;
  /** Whole milliseconds from the start of the file. */
  instant_ms: number;
  /**
   * `added` is where the owner has a break now, and `removed` a place where
   * nothing found counts. An instant holds one row, so where both are true the
   * removal is stored a millisecond later.
   */
  action: "added" | "removed";
}
