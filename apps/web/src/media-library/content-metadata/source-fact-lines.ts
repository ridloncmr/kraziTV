import type {
  AudioFacts,
  SourceHints,
  VideoFacts,
} from "../../http/contracts/media.js";
import {
  channelWords,
  codecName,
  fieldOrderWords,
  frameRateWords,
  frameSize,
  joinKnown,
} from "../../source-facts/source-fact-words.js";
import { shapeHintLabel } from "../source-hints/source-hint-words.js";

/**
 * Describes a file's picture on one line, leaving out each fact the scan could
 * not learn. `hasVideo` decides what a null block means, and is null before a
 * scan. The owner's hints come last, an interlacing hint in place of what the
 * scan found, since it wins. Nothing known and nothing hinted has no line.
 */
export function videoLine(
  video: VideoFacts | null,
  hasVideo: boolean | null,
  hints: SourceHints | null,
): string | null {
  const interlacingHinted = hints !== null && hints.interlaced !== null;
  const scanned =
    video && interlacingHinted ? { ...video, fieldOrder: null } : video;
  const known = [
    ...(scanned ? pictureFacts(scanned) : [undescribedLine(hasVideo)]),
    ...(hints ? hintFacts(hints) : []),
  ];
  return joinKnown(known) || null;
}

/** What the scan learned about the picture, with null for each unknown. */
function pictureFacts(video: VideoFacts): (string | null)[] {
  const { codec, pixelFormat, frameRate } = video;
  const depth = bitDepth(pixelFormat);
  return [
    frameSize(video),
    frameRate && frameRateWords(frameRate),
    depth === null ? codecName(codec) : `${codecName(codec)} (${depth}-bit)`,
    fieldOrderWords(video),
  ];
}

/** Each hint the owner set, marked as theirs. */
function hintFacts({ interlaced, shape, playSafe }: SourceHints): string[] {
  return [
    interlaced !== null && (interlaced ? "interlaced" : "progressive"),
    shape !== null && shapeHintLabel(shape),
    playSafe && "play it safe",
  ]
    .filter((hint) => hint !== false)
    .map((hint) => `${hint} (your hint)`);
}

/** Describes a file's sound on one line. `hasAudio` decides what a null block means. */
export function audioLine(
  audio: AudioFacts | null,
  hasAudio: boolean | null,
): string | null {
  if (audio === null) return undescribedLine(hasAudio);
  return joinKnown([
    codecName(audio.codec),
    channelWords(audio),
    `${audio.sampleRate / 1000} kHz`,
  ]);
}

/**
 * Words a track with no facts: one the file has must not look absent, so it
 * says it could not be read, while one the file lacks has no line.
 */
function undescribedLine(hasTrack: boolean | null): string | null {
  return hasTrack ? "Could not be read" : null;
}

/**
 * Reads the bit depth ffprobe's pixel format ends with, such as the 10 in
 * `yuv420p10le`. An 8-bit format names no byte order, so one that names it
 * without a depth listed here is unknown rather than guessed.
 */
function bitDepth(pixelFormat: string): number | null {
  if (!/(le|be)$/.test(pixelFormat)) return 8;
  const depth = /(9|10|12|14|16)(le|be)$/.exec(pixelFormat);
  return depth && Number(depth[1]);
}
