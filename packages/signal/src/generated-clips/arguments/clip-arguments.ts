import { assertPositiveSafeInteger } from "@krazitv/process";

import { gainFilter } from "../../ffmpeg/packaging/arguments/filters/gain-filter.js";
import type { GeneratedClip } from "../contracts.js";
import { clipBackground, drawClipFront } from "./clip-picture.js";

/**
 * Raise this with every change to what a clip looks or sounds like, so clips
 * made before it are made again.
 */
export const CLIP_RENDERER_VERSION = 1;

/** How long the music takes to fade out at the clip's end. */
const FADE_OUT_MS = 500;

/**
 * Builds the one FFmpeg run that writes a clip as an MP4 a browser plays and
 * the packager reads like any other file. It is no broadcast: nothing paces it.
 */
export function buildClipArguments(
  clip: GeneratedClip,
  {
    outputFile,
    gainDb,
    fontFile,
  }: {
    /** Null makes the same clip and keeps nothing of it. */
    outputFile: string | null;
    /** What levels the music as the clip plays it; 0 leaves it alone. */
    gainDb: number;
    fontFile?: string | undefined;
  },
): string[] {
  assertPositiveSafeInteger(clip.lengthMs, "lengthMs");
  const background = clipBackground(clip);
  const sound = clipSound(clip, gainDb);
  return [
    ...["-hide_banner", "-nostdin", "-nostats", "-loglevel", "error"],
    ...background.input,
    ...sound.input,
    ...["-t", seconds(clip.lengthMs)],
    // `V` passes over a cover picture, which would be a still.
    ...["-map", "0:V:0", "-map", "1:a:0"],
    ...["-map_metadata", "-1", "-map_chapters", "-1"],
    ...["-abort_on", "empty_output_stream"],
    ...["-vf", drawClipFront(background.filter, clip, fontFile)],
    ...sound.filter,
    // Not a slower preset: x264's trellis step, which this one leaves out, has
    // crashed FFmpeg. The cap is for static, which barely compresses.
    ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"],
    ...["-maxrate", "12M", "-bufsize", "24M", "-pix_fmt", "yuv420p"],
    ...["-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"],
    ...(outputFile === null
      ? ["-f", "null", "-"]
      : // The index goes first, so a browser can start before it has the whole file.
        ["-movflags", "+faststart", "-f", "mp4", "-y", outputFile]),
  ];
}

/**
 * Builds a run that writes nothing and logs how loud the music is as the clip
 * plays it, and its highest peak, because a quiet opening may be far from the whole piece's loudness.
 */
export function buildLoudnessArguments(
  musicFile: string,
  lengthMs: number,
): string[] {
  const filters = [
    ...playedMusic(lengthMs),
    "ebur128=framelog=quiet:peak=sample",
  ];
  return [
    ...["-hide_banner", "-nostdin", "-nostats", "-loglevel", "info"],
    ...["-i", musicFile, "-map", "0:a:0", "-af", filters.join(",")],
    ...["-f", "null", "-"],
  ];
}

/** The clip's sound: music from its beginning, or silence as long as the clip. */
function clipSound(
  { musicFile, lengthMs }: GeneratedClip,
  gainDb: number,
): { input: string[]; filter: string[] } {
  if (musicFile === null) {
    const silence = "anullsrc=channel_layout=stereo:sample_rate=48000";
    return { input: ["-f", "lavfi", "-i", silence], filter: [] };
  }
  const filters = [
    ...playedMusic(lengthMs),
    ...(gainDb === 0 ? [] : [gainFilter(gainDb)]),
  ];
  return { input: ["-i", musicFile], filter: ["-af", filters.join(",")] };
}

/** The part of the music a clip plays, in stereo, faded out at its end. */
function playedMusic(lengthMs: number): string[] {
  const fadeAtMs = Math.max(0, lengthMs - FADE_OUT_MS);
  return [
    "aformat=sample_fmts=fltp:channel_layouts=stereo",
    "aresample=48000",
    "asetpts=PTS-STARTPTS",
    // Music shorter than the clip is followed by silence, never by a gap.
    "apad",
    `atrim=duration=${seconds(lengthMs)}`,
    `afade=t=out:st=${seconds(fadeAtMs)}:d=${seconds(FADE_OUT_MS)}`,
  ];
}

/** Writes whole milliseconds as the seconds FFmpeg takes. */
function seconds(milliseconds: number): string {
  return `${milliseconds / 1_000}`;
}
