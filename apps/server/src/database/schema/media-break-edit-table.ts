/** One instant of a media item where the owner settled whether a break goes. */
export interface MediaBreakEditTable {
  media_item_id: string;
  /** Whole milliseconds from the start of the file. */
  instant_ms: number;
  /**
   * A move stores its new instant as added, and its old one as removed unless
   * the owner had put the break there, which leaves nothing to remove.
   */
  action: "added" | "removed";
}
