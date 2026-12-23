import type { ProcessSpawner } from "@krazitv/process";

import type { MediaProbeResult, VideoFacts } from "../contracts.js";
import { runProbeProcess } from "../run-probe-process.js";
import { parseIdetOutput } from "./parse-idet-output.js";

const SAMPLE_SECONDS = 30;

/**
 * Decodes a short sample and judges whether its picture is interlaced, for a
 * file whose header does not say. Null means the picture gave no clear answer.
 * Undefined means the decode failed or was stopped, so a later scan should try
 * again. Never rejects, because a file is playable without this fact.
 */
export async function detectFieldOrder(
  path: string,
  { durationMs }: Pick<MediaProbeResult, "durationMs">,
  { ffmpegPath, spawner }: { ffmpegPath: string; spawner: ProcessSpawner },
  stop: AbortController,
): Promise<VideoFacts["fieldOrder"] | undefined> {
  if (stop.signal.aborted) return undefined;
  try {
    const { exit, stderrTail } = await runProbeProcess(
      spawner,
      { command: ffmpegPath, args: buildIdetArguments(path, durationMs) },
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
function buildIdetArguments(path: string, durationMs: number): string[] {
  const startSeconds = (durationMs / 10 / 1_000).toFixed(3);
  return [
    "-nostdin",
    ...["-v", "info"],
    ...["-ss", startSeconds, "-t", String(SAMPLE_SECONDS)],
    ...["-i", path, "-map", "0:V:0", "-vf", "idet"],
    ...["-f", "null", "-"],
  ];
}
