/**
 * Two positive integers kept apart, because dividing would round values such as
 * 24000/1001 that packaging must reproduce exactly.
 */
export interface Ratio {
  num: number;
  den: number;
}

/** What ffprobe reports about the first video stream that is not cover art. */
export interface VideoFacts {
  /** ffprobe's `codec_name`, such as `h264`. */
  codec: string;
  profile: string | null;
  level: number | null;
  /** Stored frame size, before the sample aspect ratio is applied. */
  width: number;
  height: number;
  sampleAspectRatio: Ratio | null;
  pixelFormat: string;
  fieldOrder: "progressive" | "interlaced" | null;
  /** Where `fieldOrder` came from; null exactly when it is null. */
  fieldOrderSource: "header" | "detected" | null;
  frameRate: Ratio | null;
}

/** What ffprobe reports about the first audio stream. */
export interface AudioFacts {
  /** ffprobe's `codec_name`, such as `aac`. */
  codec: string;
  channels: number;
  sampleRate: number;
  channelLayout: string | null;
}

/**
 * The technical facts about one file's picture and sound. A block is null when
 * the file has no such stream, or when ffprobe could not describe it.
 */
export interface SourceFacts {
  video: VideoFacts | null;
  audio: AudioFacts | null;
}

export interface SubtitleTrack {
  /** Counts subtitle streams only, from zero, as FFmpeg's `0:s:N` does. */
  index: number;
  /** Null when ffprobe does not recognize the codec. */
  codec: string | null;
  /** The language tag as written in the file. */
  language: string | null;
  forced: boolean;
  default: boolean;
}

/**
 * The file's state just before it was probed, so a later scan can tell whether
 * it changed. Both are null when the file's state could not be read.
 */
export interface FileStamp {
  /** Bytes. */
  fileSize: number | null;
  /** Epoch milliseconds, truncated to a whole one. */
  fileModifiedAt: number | null;
}

/** The normalized facts one probe contributes before any metadata enrichment. */
export interface MediaProbeResult extends SourceFacts, FileStamp {
  /** Positive whole milliseconds, rounded once from ffprobe's seconds. */
  durationMs: number;
  hasAudio: boolean;
  /** False for audio-only media, including media whose only picture is cover art. */
  hasVideo: boolean;
  /** Every subtitle track in stream order. */
  subtitleTracks: SubtitleTrack[];
}

export interface MediaProbeOptions {
  signal?: AbortSignal;
}

/** Probes one media file at a time; concurrency is the caller's policy. */
export interface MediaProber {
  probe(path: string, options?: MediaProbeOptions): Promise<MediaProbeResult>;
}
