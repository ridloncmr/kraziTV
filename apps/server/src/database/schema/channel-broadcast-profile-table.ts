import type { BroadcastProfile } from "@krazitv/signal";

/**
 * A channel's broadcast profile; a channel without a row has the defaults.
 * Kept apart from `channel_programming_settings` because saving one never
 * changes programming.
 */
export interface ChannelBroadcastProfileTable {
  channel_id: string;
  size_mode: BroadcastProfile["sizeMode"];
  ceiling: BroadcastProfile["ceiling"];
  quality: BroadcastProfile["quality"];
  effort: BroadcastProfile["effort"];
  deinterlace: BroadcastProfile["deinterlace"];
  narrow_aspect: BroadcastProfile["narrowAspect"];
  sound: BroadcastProfile["sound"];
  created_at: number;
  updated_at: number;
}
