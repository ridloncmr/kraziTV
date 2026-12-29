import type { SqliteBoolean } from "../columns/sqlite-boolean.js";

/** One media item the owner asked to have checked for breaks; gone once it was. */
export interface MediaBreakRequestTable {
  media_item_id: string;
  /** Whether it goes ahead of every file waiting without this. */
  goes_first: SqliteBoolean;
  runs_while_paused: SqliteBoolean;
  /** Whether to check the file even when its own chapter marks are breaks enough. */
  includes_chapter_marks: SqliteBoolean;
  requested_at: number;
}
