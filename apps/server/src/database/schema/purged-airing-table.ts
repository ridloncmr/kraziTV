import type { PlaybackMode } from "@krazitv/krazi-brain";

/**
 * The last time a channel aired one content of a collection in one ordered
 * mode from a file a purge has since deleted with its schedule entries. The
 * show resumes after another file of the same content while the collection
 * holds one.
 */
export interface PurgedAiringTable {
  channel_id: string;
  media_collection_id: string;
  playback_mode: PlaybackMode;
  /** The episode or movie the file held, as `contentKey` names it. */
  content_key: string;
  /** The purged entry's place among everything the channel aired. */
  sequence_number: number;
  /** The position it held in the mode's order. */
  playback_index: number;
}
