import type { ClipType } from "@krazitv/media";

/**
 * One thing a channel's bucket holds, in saved order: a collection, a single
 * media item, or a generated clip, as an explicit either/or a check enforces.
 * A source is in a bucket at most once.
 */
export interface ChannelBucketMemberTable {
  channel_id: string;
  bucket: Exclude<ClipType, "show">;
  position: number;
  source_kind: "collection" | "media_item" | "generated";
  media_collection_id: string | null;
  media_item_id: string | null;
  /** Local minutes after midnight, half-open; both null means any time. */
  start_minute: number | null;
  end_minute: number | null;
  created_at: number;
}
