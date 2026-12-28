import type { DecodeTools } from "../child-process/contracts.js";
import { describeFailedExit } from "../child-process/describe-failed-exit.js";
import { runChildProcess } from "../child-process/run-child-process.js";
import { BreakDetectionError } from "./break-detection-error.js";

/**
 * Runs one decode and keeps the stderr lines a filter's report is made of,
 * however many there are, dropping the rest as they arrive.
 * Undefined means `stop` was aborted, which says nothing about the file; a stop
 * that came first starts nothing.
 * Rejects with a BreakDetectionError when the file could not be decoded.
 */
export async function readFfmpegReport(
  args: string[],
  isReportLine: (line: string) => boolean,
  { ffmpegPath, spawner }: DecodeTools,
  stop: AbortController,
): Promise<string[] | undefined> {
  if (stop.signal.aborted) return undefined;

  const report: string[] = [];
  const { exit, stderrTail } = await runChildProcess(
    spawner,
    { command: ffmpegPath, args },
    stop,
    (line) => {
      if (isReportLine(line)) report.push(line);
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
  return report;
}
