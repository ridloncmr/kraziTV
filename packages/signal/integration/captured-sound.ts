// What a viewer hears in a broadcast capture: layouts, holes, and each speaker.
import { expect } from "vitest";

import { runFfmpeg } from "./real-ffmpeg.js";

/** FFmpeg's report of every sound frame a capture decodes to: time, layout, and length. */
function reportSoundFrames(capture: Buffer): string {
  return runFfmpeg(
    ["-i", "pipe:0", "-vn", "-af", "ashowinfo", "-f", "null", "-"],
    "FFmpeg could not decode the capture's sound",
    capture,
  );
}

/** Every channel layout a capture's sound decodes to, one entry per audio frame. */
export function decodedLayouts(capture: Buffer): string[] {
  return [
    ...reportSoundFrames(capture).matchAll(/channels:(\d+) chlayout:(\S+)/g),
  ].map(([, channels, layout]) => `${channels} ${layout}`);
}

/** When one speaker of a capture is heard, as seconds from its first sound frame. */
export function soundSpans(
  capture: Buffer,
  speaker: "FL" | "BL",
): { from: number; to: number }[] {
  const report = runFfmpeg(
    [
      ...["-i", "pipe:0", "-vn", "-af"],
      `asetpts=PTS-STARTPTS,pan=mono|c0=${speaker},silencedetect=d=0.5`,
      ...["-f", "null", "-"],
    ],
    `FFmpeg could not listen to the ${speaker} speaker`,
    capture,
  );
  const spans: { from: number; to: number }[] = [];
  let from = 0;
  for (const [, edge, at] of report.matchAll(
    /silence_(start|end): (-?[\d.]+)/g,
  )) {
    if (edge === "end") from = Number(at);
    else if (Number(at) - from > 0.1) spans.push({ from, to: Number(at) });
  }
  return spans;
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

/** When a recording's tone comes back after each quiet moment of a tenth of a second or more, in seconds. */
export function toneReturns(recording: Buffer): number[] {
  const report = runFfmpeg(
    [
      ...["-i", "pipe:0", "-vn", "-af", "silencedetect=n=-30dB:d=0.1"],
      ...["-f", "null", "-"],
    ],
    "FFmpeg could not listen for the recording's quiet moments",
    recording,
  );
  return [...report.matchAll(/silence_end: ([\d.]+)/g)].map(([, atS]) =>
    Number(atS),
  );
}

/**
 * How loud a recording is, or a part of it in seconds from its first sound
 * frame: the integrated loudness the break scan measures files by.
 */
export function loudnessLufs(
  recording: Buffer,
  { fromS, toS }: { fromS: number; toS: number } = { fromS: 0, toS: 1e6 },
): number {
  const report = runFfmpeg(
    [
      ...["-i", "pipe:0", "-vn", "-af"],
      `asetpts=PTS-STARTPTS,aselect=between(t\\,${fromS}\\,${toS}),ebur128=framelog=quiet`,
      ...["-f", "null", "-"],
    ],
    "FFmpeg could not measure the recording's loudness",
    recording,
  );
  const measured = /^\s+I:\s+(\S+) LUFS$/m.exec(report);
  expect(measured, report).not.toBeNull();
  return Number(measured?.[1]);
}

/** The highest sample a recording's sound decodes to, in dB; above 0 it is overloaded. */
export function peakDb(recording: Buffer): number {
  const report = runFfmpeg(
    [
      ...["-i", "pipe:0", "-vn", "-af"],
      // The decoder's own float samples, which are not cut off at full scale.
      "astats=measure_perchannel=none:measure_overall=Peak_level",
      ...["-f", "null", "-"],
    ],
    "FFmpeg could not measure the recording's peaks",
    recording,
  );
  const measured = /Peak level dB: (\S+)/.exec(report);
  expect(measured, report).not.toBeNull();
  return Number(measured?.[1]);
}
