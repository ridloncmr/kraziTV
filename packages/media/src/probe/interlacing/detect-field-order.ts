import type { ProcessSpawner } from "@krazitv/process";

import type { MediaProbeResult, VideoFacts } from "../contracts.js";
import { runProbeProcess } from "../run-probe-process.js";
import { parseIdetOutput } from "./parse-idet-output.js";

// Decoding dominates a scan, and five seconds settle nearly every progressive
// picture. They are too few to call one interlaced: progressive files can show
// false hits for seconds on end.
const SHORT_SAMPLE_SECONDS = 5;
const LONG_SAMPLE_SECONDS = 30;

/** The tools one decode needs. */
interface DecodeTools {
  ffmpegPath: string;
  spawner: ProcessSpawner;
}

/**
 * Decodes a short sample and judges whether its picture is interlaced, for a
 * file whose header does not say. Only a progressive sample with no interlaced
 * frame settles it; any other gets a long one, whose answer stands. Null means
 * the long one gave no clear answer.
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
  const settled =
    quick === undefined ||
    (quick.fieldOrder === "progressive" && !quick.sawInterlacing);
  return (settled ? quick : await judge(LONG_SAMPLE_SECONDS))?.fieldOrder;
}

/**
 * Runs one decode and judges its counts. Undefined means it failed or was
 * stopped; a stop that came before it starts nothing.
 */
async function judgeSample(
  args: string[],
  { ffmpegPath, spawner }: DecodeTools,
  stop: AbortController,
): Promise<ReturnType<typeof parseIdetOutput>> {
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
