import type { SourceHints } from "../../source-hints/contracts.js";
import type { SqliteBoolean } from "../columns/sqlite-boolean.js";

/**
 * The owner's source hints on one media item; an item without a row has none,
 * and a row always holds at least one. Kept apart from `media_items`, whose
 * facts scans replace.
 */
export interface MediaItemSourceHintsTable {
  media_item_id: string;
  /** Null for no hint. */
  interlaced: SqliteBoolean | null;
  shape: SourceHints["shape"];
  play_safe: SqliteBoolean;
  created_at: number;
  updated_at: number;
}
