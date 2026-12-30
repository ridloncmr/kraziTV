import type { PlaybackMode } from "@krazitv/krazi-brain";

/**
 * One guide-visible program. `playback_mode` and `playback_index` are null
 * together, for a single-item block; a deleted block or collection leaves
 * its entries as history with that reference nulled.
 */
export interface ScheduleEntryTable {
  id: string;
  channel_id: string;
  media_item_id: string;
  /** Copied at generation so the guide stays stable across rescans. */
  title: string;
  starts_at: number;
  /** When the next program may start, after its media and its breaks. */
  ends_at: number;
  /** The media's own length, without breaks. */
  duration_ms: number;
  sequence_number: number;
  programming_block_id: string | null;
  media_collection_id: string | null;
  playback_mode: PlaybackMode | null;
  playback_index: number | null;
  /**
   * The media the last break to air any had aired by the end of this entry's
   * breaks, as a JSON list; null while the channel had aired no clip.
   */
  last_break_media_item_ids: string | null;
  created_at: number;
  updated_at: number;
}
