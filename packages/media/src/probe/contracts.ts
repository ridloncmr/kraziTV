/**
 * Two positive integers kept apart, because dividing would round values such as
 * 24000/1001 that packaging must reproduce exactly.
 */
export interface Ratio {
  num: number;
  den: number;
}

/**
 * What ffprobe reports about the first video stream that is not cover art. Only
 * `fieldOrder` may instead come from the picture itself.
 */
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

/** A chapter mark as written in the file, before anything judges its use. */
export interface ChapterMark {
  /** Whole milliseconds from the start of the file, rounded once. */
  startMs: number;
  title: string | null;
}

/**
 * The file's state just before it was probed, so a later scan can tell whether
 * it changed. Both are null when the file's state could not be read, or when
 * detecting interlacing failed and the next scan should try again.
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
  /**
   * Every readable chapter mark in file order; empty when there are none. Null
   * only in a `savedResult` from before chapters were read, never from a fresh
   * probe.
   */
  chapters: ChapterMark[] | null;
}

/**
 * What an earlier probe detected for a file whose header does not say whether
 * it is interlaced, with the file's state at that time.
 */
export interface StoredDetection {
  fileSize: number;
  fileModifiedAt: number;
  /** Null when the picture gave no clear answer, which is kept as well. */
  fieldOrder: VideoFacts["fieldOrder"];
}

export interface MediaProbeOptions {
  signal?: AbortSignal;
  /** Reused instead of decoding a sample again while the file is unchanged. */
  storedDetection?: StoredDetection;
  /**
   * What an interrupted scan already read. Returned as is, with no child
   * started, while the file's size and modified time still match.
   */
  savedResult?: MediaProbeResult;
}

/** Probes one media file at a time; concurrency is the caller's policy. */
export interface MediaProber {
  probe(path: string, options?: MediaProbeOptions): Promise<MediaProbeResult>;
}
