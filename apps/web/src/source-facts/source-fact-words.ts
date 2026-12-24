import type { AudioFacts, Ratio, VideoFacts } from "../http/contracts/media.js";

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

/** Joins the facts that are known, so an unknown one leaves no gap. */
export function joinKnown(facts: (string | null)[]): string {
  return facts.filter((fact) => fact !== null).join(", ");
}

/**
 * Names the stored frame size, and the size shown on screen when pixels that
 * are not square change it. The shown width rounds to an even number, as
 * broadcast frames do, so 720x480 at 32:27 reads 854 as DVD owners expect.
 */
export function frameSize({
  width,
  height,
  sampleAspectRatio,
}: Pick<VideoFacts, "width" | "height" | "sampleAspectRatio">): string {
  const stored = `${width}x${height}`;
  if (sampleAspectRatio === null) return stored;
  const shown = (width * sampleAspectRatio.num) / sampleAspectRatio.den;
  const evenShown = 2 * Math.round(shown / 2);
  // A ratio a hair off square changes nothing an owner could see. The whole
  // pixel check keeps an odd square-pixel width from reading as its even one.
  if (Math.round(shown) === width || evenShown === width) return stored;
  return `${stored} (shown as ${evenShown}x${height})`;
}

/** Rounds a frame rate as owners know it, so a film's 24000/1001 reads 23.98. */
export function frameRateWords({ num, den }: Ratio): string {
  return `${Number((num / den).toFixed(2))} fps`;
}

/** Says whether the picture is interlaced, marking what the scan had to look for. */
export function fieldOrderWords({
  fieldOrder,
  fieldOrderSource,
}: Pick<VideoFacts, "fieldOrder" | "fieldOrderSource">): string | null {
  return fieldOrder && fieldOrderSource === "detected"
    ? `${fieldOrder} (detected)`
    : fieldOrder;
}

/**
 * Names a codec as owners know it. Most of the rest are initials, such as
 * `hevc` and `dts`, so one missing here reads in capitals, never as a code.
 */
export function codecName(codec: string): string {
  if (codec.startsWith("pcm_")) return "PCM";
  return CODEC_NAMES[codec] ?? codec.toUpperCase().replaceAll("_", " ");
}

/**
 * Names the speaker layout, dropping where ffprobe says the surrounds sit, as
 * in `5.1(side)`. A layout owners would not know falls back to the channel
 * count, which is always stored.
 */
export function channelWords({
  channels,
  channelLayout,
}: Pick<AudioFacts, "channels" | "channelLayout">): string {
  const surround = /^\d\.\d(\.\d)?(?=\(|$)/.exec(channelLayout ?? "");
  if (surround) return surround[0];
  if (channels === 1) return "mono";
  return channels === 2 ? "stereo" : `${channels} channels`;
}
