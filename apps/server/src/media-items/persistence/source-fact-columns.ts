import type { SourceFacts } from "@krazitv/media";
import type { Selectable } from "kysely";

import type { MediaItemTable } from "../../database/schema/media-item-table.js";

/**
 * Written with every successful probe. A change that records another fact
 * raises it, so items probed before that change can be told apart. Raising it
 * also discards every saved probe and stored interlacing detection, so the next
 * scans decode the whole library again. A fact that needs no decoding keeps its
 * own version instead, as `CHAPTERS_VERSION` does, and saved probes without it
 * read as not having it yet.
 */
export const SOURCE_FACTS_VERSION = 1;

/** The columns one item's source facts are read from. */
export const SOURCE_FACT_COLUMNS = [
  "video_codec",
  "video_profile",
  "video_level",
  "video_width",
  "video_height",
  "video_sar_num",
  "video_sar_den",
  "video_pixel_format",
  "video_field_order",
  "video_field_order_source",
  "video_frame_rate_num",
  "video_frame_rate_den",
  "audio_codec",
  "audio_channels",
  "audio_sample_rate",
  "audio_channel_layout",
  "source_facts_version",
] as const satisfies readonly (keyof MediaItemTable)[];

type SourceFactColumns = Pick<
  Selectable<MediaItemTable>,
  (typeof SOURCE_FACT_COLUMNS)[number]
>;

/** Encodes one successful probe's facts for storage. */
export function toSourceFactColumns({
  video,
  audio,
}: SourceFacts): SourceFactColumns {
  return {
    video_codec: video?.codec ?? null,
    video_profile: video?.profile ?? null,
    video_level: video?.level ?? null,
    video_width: video?.width ?? null,
    video_height: video?.height ?? null,
    video_sar_num: video?.sampleAspectRatio?.num ?? null,
    video_sar_den: video?.sampleAspectRatio?.den ?? null,
    video_pixel_format: video?.pixelFormat ?? null,
    video_field_order: video?.fieldOrder ?? null,
    video_field_order_source: video?.fieldOrderSource ?? null,
    video_frame_rate_num: video?.frameRate?.num ?? null,
    video_frame_rate_den: video?.frameRate?.den ?? null,
    audio_codec: audio?.codec ?? null,
    audio_channels: audio?.channels ?? null,
    audio_sample_rate: audio?.sampleRate ?? null,
    audio_channel_layout: audio?.channelLayout ?? null,
    source_facts_version: SOURCE_FACTS_VERSION,
  };
}

/**
 * Decodes stored source facts, or null for an item no scan has recorded facts
 * for. Every read of them goes through here, so all agree on what unknown means.
 */
export function toSourceFacts(row: SourceFactColumns): SourceFacts | null {
  if (row.source_facts_version === null) return null;
  return { video: toVideoFacts(row), audio: toAudioFacts(row) };
}

/** Decodes the video block, null unless every fact a block always has is stored. */
function toVideoFacts(row: SourceFactColumns): SourceFacts["video"] {
  const {
    video_codec: codec,
    video_width: width,
    video_height: height,
    video_pixel_format: pixelFormat,
  } = row;
  if (
    codec === null ||
    width === null ||
    height === null ||
    pixelFormat === null
  ) {
    return null;
  }
  return {
    codec,
    profile: row.video_profile,
    level: row.video_level,
    width,
    height,
    sampleAspectRatio: toRatio(row.video_sar_num, row.video_sar_den),
    pixelFormat,
    fieldOrder: row.video_field_order,
    fieldOrderSource: row.video_field_order_source,
    frameRate: toRatio(row.video_frame_rate_num, row.video_frame_rate_den),
  };
}

/** Decodes the audio block, null unless every fact a block always has is stored. */
function toAudioFacts(row: SourceFactColumns): SourceFacts["audio"] {
  const {
    audio_codec: codec,
    audio_channels: channels,
    audio_sample_rate: sampleRate,
  } = row;
  if (codec === null || channels === null || sampleRate === null) return null;
  return {
    codec,
    channels,
    sampleRate,
    channelLayout: row.audio_channel_layout,
  };
}

/** Joins a ratio's two columns, which are stored together or not at all. */
function toRatio(
  num: number | null,
  den: number | null,
): { num: number; den: number } | null {
  return num === null || den === null ? null : { num, den };
}
