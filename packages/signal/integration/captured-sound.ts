// What a viewer hears in a broadcast capture, speaker by speaker.
import { runFfmpeg } from "./real-ffmpeg.js";

/** Every channel layout a capture's sound decodes to, one entry per audio frame. */
export function decodedLayouts(capture: Buffer): string[] {
  const report = runFfmpeg(
    ["-i", "pipe:0", "-vn", "-af", "ashowinfo", "-f", "null", "-"],
    "FFmpeg could not decode the capture's sound",
    capture,
  );
  return [...report.matchAll(/channels:(\d+) chlayout:(\S+)/g)].map(
    ([, channels, layout]) => `${channels} ${layout}`,
  );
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
