import type { ClipType } from "@krazitv/media";
import type { Generated } from "kysely";

import type { SqliteBoolean } from "../columns/sqlite-boolean.js";

export type MediaItemStatus = "available" | "missing" | "probe_failed";

export interface MediaItemTable {
  id: string;
  media_root_id: string;
  path: string;
  path_key: string;
  title: string;
  duration_ms: number | null;
  has_audio: SqliteBoolean | null;
  /** Null for items cataloged before video detection. */
  has_video: SqliteBoolean | null;
  status: MediaItemStatus;
  probe_error: string | null;
  created_at: number;
  updated_at: number;
  last_seen_at: number;
  last_probed_at: number | null;
  /** When a user removed the item from the catalog; null while it is cataloged. */
  removed_at: number | null;
  /** The probed source facts; null when unknown or the file has no such stream. */
  video_codec: string | null;
  video_profile: string | null;
  video_level: number | null;
  video_width: number | null;
  video_height: number | null;
  video_sar_num: number | null;
  video_sar_den: number | null;
  video_pixel_format: string | null;
  video_field_order: "progressive" | "interlaced" | null;
  video_field_order_source: "header" | "detected" | null;
  video_frame_rate_num: number | null;
  video_frame_rate_den: number | null;
  audio_codec: string | null;
  audio_channels: number | null;
  audio_sample_rate: number | null;
  audio_channel_layout: string | null;
  /** A JSON array of the probe's `SubtitleTrack`s, in stream order. */
  subtitle_tracks: string | null;
  /** The file's size and modified time when probed, to tell a later change. */
  probed_file_size: number | null;
  probed_file_modified_at: number | null;
  /** Null until a scan has recorded source facts; see `SOURCE_FACTS_VERSION`. */
  source_facts_version: number | null;
  /** Null until a scan has read the file's chapters; see `CHAPTERS_VERSION`. */
  chapters_version: number | null;
  /** The owner's type for this file alone; null means the same as its folder. */
  clip_type: ClipType | null;
  /** What `resolveClipType` makes of the file's own type and its folders'. */
  effective_clip_type: Generated<ClipType>;
  /** Whether a bumper leads into a break or back from one; null serves either way. */
  bumper_direction: "out" | "in" | null;
  /**
   * How loud the whole file is, measured once it is a clip or in a bucket. Null
   * when it was not, or has no one loudness: `loudness_measured_at` tells. It
   * may be of an earlier version of the file, so read `currentLoudness` instead.
   */
  loudness_lufs: number | null;
  /** When this last tried to measure it, whether or not that gave a loudness. */
  loudness_measured_at: number | null;
  /**
   * The version of the file that is of, and the tries below, compared as a check
   * for breaks' is.
   */
  loudness_file_size: number | null;
  loudness_file_modified_at: number | null;
  /** How often measuring that version began and never ended, as if kraziTV stopped. */
  loudness_tries: Generated<number>;
}
