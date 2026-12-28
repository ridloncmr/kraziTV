/** One instant of a media item where the owner settled whether a break goes. */
export interface MediaBreakEditTable {
  media_item_id: string;
  /** Whole milliseconds from the start of the file. */
  instant_ms: number;
  /** A move stores both: its old instant removed and its new one added. */
  action: "added" | "removed";
}
