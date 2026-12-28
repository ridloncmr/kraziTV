import type { DecodeTools } from "../../child-process/contracts.js";
import { describeFailedExit } from "../../child-process/describe-failed-exit.js";
import { runChildProcess } from "../../child-process/run-child-process.js";
import { BreakDetectionError } from "../break-detection-error.js";
import type { BreakDetectionFacts } from "../contracts.js";
import {
  isSoundReportLine,
  parseSoundReport,
  type SoundFacts,
} from "./parse-sound-report.js";
import { rankSilences } from "./rank-silences.js";
import { buildSoundArguments } from "./sound-arguments.js";

/**
 * Decodes a file's first audio stream once for its ranked silences and its
 * loudness. A file with no sound has neither, and starts nothing.
 * Undefined means `stop` was aborted, which says nothing about the file.
 * Rejects with a BreakDetectionError when the file could not be decoded.
 */
export async function detectSilences(
  path: string,
  facts: BreakDetectionFacts,
  { ffmpegPath, spawner }: DecodeTools,
  stop: AbortController,
): Promise<SoundFacts | undefined> {
  if (stop.signal.aborted) return undefined;
  if (!facts.hasAudio) return { silences: [], loudnessLufs: null };

  const report: string[] = [];
  const { exit, stderrTail } = await runChildProcess(
    spawner,
    { command: ffmpegPath, args: buildSoundArguments(path) },
    stop,
    (line) => {
      if (isSoundReportLine(line)) report.push(line);
    },
  ).catch((cause: unknown) => {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new BreakDetectionError(`FFmpeg could not be started: ${detail}`, {
      cause,
    });
  });
  // A stopped FFmpeg may still exit cleanly, with only part of the report.
  if (stop.signal.aborted) return undefined;
  const failure = describeFailedExit("FFmpeg", exit, stderrTail);
  if (failure !== undefined) throw new BreakDetectionError(failure);

  const { silences, loudnessLufs } = parseSoundReport(report, facts.durationMs);
  return { silences: rankSilences(silences, facts), loudnessLufs };
}
