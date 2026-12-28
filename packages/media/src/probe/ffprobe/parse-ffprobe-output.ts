import {
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
} from "@krazitv/process";

import type {
  AudioFacts,
  ChapterMark,
  FileStamp,
  MediaProbeResult,
  Ratio,
  SubtitleTrack,
  VideoFacts,
} from "../contracts.js";
import { MediaProbeError } from "../media-probe-error.js";

/**
 * Normalizes ffprobe JSON output. Only the facts in `MediaProbeResult` cross
 * this boundary; anything else ffprobe reports stays private to the adapter.
 * Unusable stream facts never fail the probe, because a file with a readable
 * duration is still playable.
 */
export function parseFfprobeOutput(stdout: string): Omit<
  MediaProbeResult,
  keyof FileStamp | "chapters"
> & {
  chapters: ChapterMark[];
} {
  let document: unknown;
  try {
    document = JSON.parse(stdout);
  } catch (cause) {
    throw new MediaProbeError(
      "invalid_json",
      "ffprobe returned malformed JSON",
      {
        cause,
      },
    );
  }

  if (!isRecord(document) || !isRecord(document.format)) {
    throw invalidMetadata("ffprobe output has no format section");
  }

  const streams = parseStreams(document.streams);
  const video = streams.find(isPicture);
  const audio = streams.find((stream) => stream.codec_type === "audio");
  return {
    durationMs: parseDurationMs(document.format.duration),
    hasAudio: audio !== undefined,
    hasVideo: video !== undefined,
    video: video ? parseVideoFacts(video) : null,
    audio: audio ? parseAudioFacts(audio) : null,
    subtitleTracks: streams
      .filter((stream) => stream.codec_type === "subtitle")
      .map(parseSubtitleTrack),
    chapters: parseChapters(document.chapters),
  };
}

/** Whether a stream is real video, not the cover art an audio file carries. */
function isPicture(stream: Record<string, unknown>): boolean {
  return (
    stream.codec_type === "video" && !hasDisposition(stream, "attached_pic")
  );
}

/** Reads the video block, or null when a fact every picture has is unusable. */
function parseVideoFacts(stream: Record<string, unknown>): VideoFacts | null {
  const codec = textOrNull(stream.codec_name);
  const pixelFormat = textOrNull(stream.pix_fmt);
  const { width, height, level } = stream;
  if (
    codec === null ||
    pixelFormat === null ||
    !isPositiveInteger(width) ||
    !isPositiveInteger(height)
  ) {
    return null;
  }

  const fieldOrder = parseFieldOrder(stream.field_order);
  return {
    codec,
    profile: textOrNull(stream.profile),
    // ffprobe prints -99 for a codec that has no level.
    level:
      typeof level === "number" && isNonNegativeSafeInteger(level)
        ? level
        : null,
    width,
    height,
    sampleAspectRatio: parseRatio(stream.sample_aspect_ratio, ":"),
    pixelFormat,
    fieldOrder,
    fieldOrderSource: fieldOrder === null ? null : "header",
    frameRate: parseRatio(stream.avg_frame_rate, "/"),
  };
}

/** Reads the audio block, or null when a fact all audio has is unusable. */
function parseAudioFacts(stream: Record<string, unknown>): AudioFacts | null {
  const codec = textOrNull(stream.codec_name);
  const { channels } = stream;
  // Unlike the channel count, ffprobe prints the sample rate as a string.
  const sampleRate = Number(textOrNull(stream.sample_rate));
  if (
    codec === null ||
    !isPositiveInteger(channels) ||
    !isPositiveInteger(sampleRate)
  ) {
    return null;
  }
  return {
    codec,
    channels,
    sampleRate,
    channelLayout: textOrNull(stream.channel_layout),
  };
}

/**
 * Reads one subtitle track. Unreadable facts become null instead of dropping
 * the track, so later tracks keep the index FFmpeg knows them by.
 */
function parseSubtitleTrack(
  stream: Record<string, unknown>,
  index: number,
): SubtitleTrack {
  return {
    index,
    codec: textOrNull(stream.codec_name),
    language: isRecord(stream.tags) ? textOrNull(stream.tags.language) : null,
    forced: hasDisposition(stream, "forced"),
    default: hasDisposition(stream, "default"),
  };
}

/**
 * Reads the chapter marks, dropping any without a usable start. Unlike a
 * malformed stream list, a malformed chapter list is only an empty one, because
 * a file plays the same without its chapters.
 */
function parseChapters(chapters: unknown): ChapterMark[] {
  if (!Array.isArray(chapters)) return [];
  return chapters.filter(isRecord).flatMap((chapter) => {
    const startMs = parseMilliseconds(chapter.start_time);
    if (startMs === undefined) return [];
    const { tags } = chapter;
    return [{ startMs, title: isRecord(tags) ? textOrNull(tags.title) : null }];
  });
}

/**
 * Collapses ffprobe's four interlaced orders into one, because deinterlacing
 * does not depend on which field leads. Any other value is unknown.
 */
function parseFieldOrder(value: unknown): VideoFacts["fieldOrder"] {
  switch (value) {
    case "progressive":
      return "progressive";
    case "tt":
    case "bb":
    case "tb":
    case "bt":
      return "interlaced";
    default:
      return null;
  }
}

/** Reads a ratio, treating ffprobe's zero placeholders `0/0` and `0:1` as unknown. */
function parseRatio(value: unknown, separator: ":" | "/"): Ratio | null {
  if (typeof value !== "string") return null;
  const parts = value.split(separator);
  const [num, den] = parts.map(Number);
  return parts.length === 2 && isPositiveInteger(num) && isPositiveInteger(den)
    ? { num, den }
    : null;
}

/** Whether ffprobe set a disposition flag, which it prints as 0 or 1. */
function hasDisposition(
  stream: Record<string, unknown>,
  flag: "attached_pic" | "forced" | "default",
): boolean {
  return isRecord(stream.disposition) && stream.disposition[flag] === 1;
}

/** Reads a text fact, treating an absent, empty, or non-text one as unknown. */
function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** Narrows parsed JSON to a count or size a stream can really have. */
function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && isPositiveSafeInteger(value);
}

// ffprobe's JSON writer prints times as plain decimal seconds, e.g. "1320.042000".
const DECIMAL_SECONDS = /^(\d+)(?:\.(\d+))?$/;

/**
 * Rounds a time once to the nearest millisecond (halves up), or returns
 * undefined unless it is a non-negative safe integer. Rounding the decimal
 * digits directly avoids float drift that would turn "0.500500" into 500 ms
 * instead of 501 ms.
 */
function parseMilliseconds(seconds: unknown): number | undefined {
  const match =
    typeof seconds === "string" ? DECIMAL_SECONDS.exec(seconds) : null;
  if (!match) return undefined;

  const [, wholeSeconds = "", fraction = ""] = match;
  const fractionDigits = fraction.padEnd(4, "0");
  const roundUp = fractionDigits[3] >= "5" ? 1 : 0;
  const milliseconds =
    Number(wholeSeconds) * 1000 + Number(fractionDigits.slice(0, 3)) + roundUp;

  return isNonNegativeSafeInteger(milliseconds) ? milliseconds : undefined;
}

/** Reads the one fact a probe cannot do without, so zero is unusable too. */
function parseDurationMs(duration: unknown): number {
  const durationMs = parseMilliseconds(duration);
  if (durationMs === undefined || durationMs === 0) {
    throw invalidMetadata(
      `ffprobe reported an unusable duration: ${String(duration)}`,
    );
  }
  return durationMs;
}

/**
 * Treats an absent stream list as no streams; any other non-array is
 * malformed. Entries that are not objects are skipped.
 */
function parseStreams(streams: unknown): Record<string, unknown>[] {
  if (streams === undefined) return [];
  if (!Array.isArray(streams)) {
    throw invalidMetadata("ffprobe reported a malformed stream list");
  }
  return streams.filter(isRecord);
}

/** Narrows parsed JSON to an indexable object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Builds the error for JSON that parsed but lacks usable probe facts. */
function invalidMetadata(message: string): MediaProbeError {
  return new MediaProbeError("invalid_metadata", message);
}
