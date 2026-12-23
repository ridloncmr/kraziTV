import type {
  AudioFacts,
  SourceHints,
  VideoFacts,
} from "../../http/contracts/media.js";
import { shapeHintLabel } from "../source-hints/source-hint-words.js";

/** The names owners know codecs by, keyed by ffprobe's own. */
const CODEC_NAMES: Record<string, string> = {
  av1: "AV1",
  h264: "H.264",
  mpeg1video: "MPEG-1",
  mpeg2video: "MPEG-2",
  mpeg4: "MPEG-4",
  msmpeg4v2: "MPEG-4",
  msmpeg4v3: "MPEG-4",
  vc1: "VC-1",
  wmv1: "WMV",
  wmv2: "WMV",
  wmv3: "WMV",
  ac3: "AC-3",
  eac3: "E-AC-3",
  opus: "Opus",
  truehd: "TrueHD",
  vorbis: "Vorbis",
  wmav1: "WMA",
  wmav2: "WMA",
  wmapro: "WMA Pro",
};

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
  const { codec, pixelFormat, frameRate, fieldOrder, fieldOrderSource } = video;
  const depth = bitDepth(pixelFormat);
  return [
    frameSize(video),
    frameRate && `${Number((frameRate.num / frameRate.den).toFixed(2))} fps`,
    depth === null ? codecName(codec) : `${codecName(codec)} (${depth}-bit)`,
    fieldOrder &&
      (fieldOrderSource === "detected"
        ? `${fieldOrder} (detected)`
        : fieldOrder),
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

/** Joins the facts that are known, so an unknown one leaves no gap. */
function joinKnown(facts: (string | null)[]): string {
  return facts.filter((fact) => fact !== null).join(", ");
}

/**
 * Names the stored frame size, and the size shown on screen when pixels that
 * are not square change it. The shown width rounds to an even number, as
 * broadcast frames do, so 720x480 at 32:27 reads 854 as DVD owners expect.
 */
function frameSize({ width, height, sampleAspectRatio }: VideoFacts): string {
  const stored = `${width}x${height}`;
  if (sampleAspectRatio === null) return stored;
  const shown = (width * sampleAspectRatio.num) / sampleAspectRatio.den;
  const evenShown = 2 * Math.round(shown / 2);
  // A ratio a hair off square changes nothing an owner could see. The whole
  // pixel check keeps an odd square-pixel width from reading as its even one.
  if (Math.round(shown) === width || evenShown === width) return stored;
  return `${stored} (shown as ${evenShown}x${height})`;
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

/**
 * Names a codec as owners know it. Most of the rest are initials, such as
 * `hevc` and `dts`, so one missing here reads in capitals, never as a code.
 */
function codecName(codec: string): string {
  if (codec.startsWith("pcm_")) return "PCM";
  return CODEC_NAMES[codec] ?? codec.toUpperCase().replaceAll("_", " ");
}

/**
 * Names the speaker layout, dropping where ffprobe says the surrounds sit, as
 * in `5.1(side)`. A layout owners would not know falls back to the channel
 * count, which is always stored.
 */
function channelWords({ channels, channelLayout }: AudioFacts): string {
  const surround = /^\d\.\d(\.\d)?(?=\(|$)/.exec(channelLayout ?? "");
  if (surround) return surround[0];
  if (channels === 1) return "mono";
  return channels === 2 ? "stereo" : `${channels} channels`;
}
