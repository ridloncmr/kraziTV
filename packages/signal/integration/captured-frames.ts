// What a viewer decodes from a broadcast capture, frame by frame.
import { expect } from "vitest";

import { expectCleanDecode, runFfmpeg } from "./real-ffmpeg.js";

/** One frame as a viewer decodes it. */
interface DecodedFrame {
  atS: number;
  size: string;
  isKeyframe: boolean;
  /** Mean luma, 16 for black. */
  brightness: number;
}

/**
 * Decodes a capture, failing on any corrupt frame or backward timestamp, and
 * returns every frame with FFmpeg's report, which lists silences of half a
 * second or more.
 */
export function decodeCapture(
  capture: Buffer,
  videoFilter = "null",
): { analysis: string; frames: DecodedFrame[] } {
  const analysis = runFfmpeg(
    [
      ...["-i", "pipe:0", "-map", "0:v:0", "-map", "0:a:0"],
      // The null muxer otherwise takes the first item's frame rate as its
      // clock, and a faster item's frames collide on it.
      ...["-enc_time_base", "-1", "-vf", `showinfo,${videoFilter}`],
      ...["-af", "silencedetect=d=0.5", "-f", "null", "-"],
    ],
    "FFmpeg could not decode the broadcast capture",
    capture,
  );
  expectCleanDecode(analysis);
  const frames = [
    ...analysis.matchAll(
      /pts_time:([\d.]+).*? s:(\d+x\d+) .*?iskey:(\d).*? mean:\[(\d+)/g,
    ),
  ].map(([, atS, size, isKeyframe, brightness]) => ({
    atS: Number(atS),
    size: size ?? "",
    isKeyframe: isKeyframe === "1",
    brightness: Number(brightness),
  }));
  // Backward steps FFmpeg would hide in its report by dropping the frame.
  const backward = frames
    .slice(1)
    .filter((frame, index) => frame.atS <= (frames[index]?.atS ?? 0));
  expect(backward).toEqual([]);
  return { analysis, frames };
}

/** Splits a capture's frames wherever the picture changes size, in order. */
export function groupBySize(
  frames: readonly DecodedFrame[],
): { size: string; frames: DecodedFrame[] }[] {
  const groups: { size: string; frames: DecodedFrame[] }[] = [];
  for (const frame of frames) {
    const group = groups.at(-1);
    if (group?.size === frame.size) group.frames.push(frame);
    else groups.push({ size: frame.size, frames: [frame] });
  }
  return groups;
}

/**
 * Asserts one item's frames are evenly spaced at `fps`, none repeated or
 * dropped, with a keyframe every second, which the join backlog counts on
 * (ADR 0018).
 */
export function expectSteadyRate(
  frames: readonly DecodedFrame[],
  fps: number,
): void {
  // More than one GOP, so the keyframe spacing is really seen.
  expect(frames.length).toBeGreaterThan(1.5 * fps);
  const uneven = frames
    .slice(1)
    .map((frame, index) => frame.atS - (frames[index]?.atS ?? 0))
    .filter((step) => Math.abs(step - 1 / fps) > 0.001);
  expect(uneven).toEqual([]);
  const keyframes = frames.flatMap((frame, index) =>
    frame.isKeyframe ? [index] : [],
  );
  const gopFrames = Math.round(fps);
  expect(keyframes).toEqual(keyframes.map((_, index) => index * gopFrames));
  expect(keyframes).toHaveLength(Math.ceil(frames.length / gopFrames));
}

/** FFmpeg's report of every sound frame a capture decodes to: time, layout, and length. */
export function reportSoundFrames(capture: Buffer): string {
  return runFfmpeg(
    ["-i", "pipe:0", "-vn", "-af", "ashowinfo", "-f", "null", "-"],
    "FFmpeg could not decode the capture's sound",
    capture,
  );
}

/**
 * The longest hole in a capture's sound: how long after one decoded frame
 * ends the next begins, in milliseconds. A hole is time with no sound in the
 * signal at all, so FFmpeg's silence detector never reports it.
 */
export function longestSoundHoleMs(capture: Buffer): number {
  const frames = [
    ...reportSoundFrames(capture).matchAll(
      /pts_time:([\d.]+) .*?rate:(\d+) nb_samples:(\d+)/g,
    ),
  ].map(([, atS, rate, samples]) => ({
    startsS: Number(atS),
    endsS: Number(atS) + Number(samples) / Number(rate),
  }));
  expect(frames.length).toBeGreaterThan(1);
  const holesS = frames
    .slice(1)
    .map((frame, index) => frame.startsS - (frames[index]?.endsS ?? 0));
  return Math.max(...holesS) * 1_000;
}
