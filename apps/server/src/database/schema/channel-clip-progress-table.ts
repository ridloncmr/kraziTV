/**
 * How far one of a channel's clip shuffles, or its infomercials, had played after
 * the entry with this sequence number, stored only where that entry moved it. The
 * row outlives its entry, which a purge may delete.
 */
export interface ChannelClipProgressTable {
  channel_id: string;
  /** The shuffle's key in kraziBrain's `ClipProgress`, or `infomercial`. */
  cycle_key: string;
  sequence_number: number;
  /** A `ShuffleProgress` as JSON, or an `InfomercialProgress`. */
  progress: string;
}
