import type { BreakClip } from "@krazitv/krazi-brain";

/**
 * One clip of a stored break, as it was chosen: its kind and length stay
 * whatever becomes of its file.
 */
export interface ScheduleBreakClipTable {
  schedule_entry_id: string;
  break_position: number;
  /** In airing order within the break, from 0. */
  position: number;
  source_kind: "media_item" | "generated";
  /**
   * Null for a generated clip, and for one whose file a purge deleted once the
   * entry had ended.
   */
  media_item_id: string | null;
  kind: BreakClip["kind"];
  duration_ms: number;
}
