/** One chapter mark as a scan read it from a media item's file. */
export interface MediaChapterTable {
  media_item_id: string;
  /** Its place in the file's own order, since two marks may share an instant. */
  position: number;
  /** Whole milliseconds from the start of the file. */
  start_ms: number;
  title: string | null;
}
