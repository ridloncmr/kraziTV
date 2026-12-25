import type { ProcessSpawner } from "@krazitv/process";

import type { MediaProbeResult, VideoFacts } from "../contracts.js";
import { runProbeProcess } from "../run-probe-process.js";
import { parseIdetOutput } from "./parse-idet-output.js";

// Decoding dominates a scan, and five seconds settle nearly every picture. A
// still or dark one shows too little motion, so only it gets the long sample.
const SHORT_SAMPLE_SECONDS = 5;
const LONG_SAMPLE_SECONDS = 30;

/** The tools one decode needs. */
interface DecodeTools {
  ffmpegPath: string;
  spawner: ProcessSpawner;
}

/**
 * Decodes a short sample and judges whether its picture is interlaced, for a
 * file whose header does not say, then a long one when the short one gave no
 * clear answer. Null means the long one gave none either.
 * Undefined means the decode failed or was stopped, so a later scan should try
 * again. Never rejects, because a file is playable without this fact.
 */
export async function detectFieldOrder(
  path: string,
  { durationMs }: Pick<MediaProbeResult, "durationMs">,
  tools: DecodeTools,
  stop: AbortController,
): Promise<VideoFacts["fieldOrder"] | undefined> {
  const judge = (sampleSeconds: number) =>
    judgeSample(
      buildIdetArguments(path, durationMs, sampleSeconds),
      tools,
      stop,
    );
  const quick = await judge(SHORT_SAMPLE_SECONDS);
  return quick === null ? judge(LONG_SAMPLE_SECONDS) : quick;
}

/**
 * Runs one decode and judges its counts, with the same answers as
 * `detectFieldOrder`. A stop that came before it starts nothing.
 */
async function judgeSample(
  args: string[],
  { ffmpegPath, spawner }: DecodeTools,
  stop: AbortController,
): Promise<VideoFacts["fieldOrder"] | undefined> {
  if (stop.signal.aborted) return undefined;
  try {
    const { exit, stderrTail } = await runProbeProcess(
      spawner,
      { command: ffmpegPath, args },
      stop,
    );
    // A stopped FFmpeg may still print counts and exit cleanly, for a sample
    // it did not finish.
    if (stop.signal.aborted || exit.code !== 0) return undefined;
    return parseIdetOutput(stderrTail.toString("utf8"));
  } catch {
    return undefined;
  }
}

/**
 * Builds the decode, which starts a tenth of the way in to pass most intros
 * and needs `info` logging because `idet` reports its counts there. `0:V:0` is
 * the first picture that is not cover art, the one `parseFfprobeOutput`
 * describes; left to choose, FFmpeg takes the largest instead.
 */
function buildIdetArguments(
  path: string,
  durationMs: number,
  sampleSeconds: number,
): string[] {
  const startSeconds = (durationMs / 10 / 1_000).toFixed(3);
  return [
    "-nostdin",
    ...["-v", "info"],
    ...["-ss", startSeconds, "-t", String(sampleSeconds)],
    ...["-i", path, "-map", "0:V:0", "-vf", "idet"],
    ...["-f", "null", "-"],
  ];
}
