import type { DecodeTools } from "../../child-process/contracts.js";
import { describeFailedExit } from "../../child-process/describe-failed-exit.js";
import {
  runChildProcess,
  type ChildProcessOptions,
} from "../../child-process/run-child-process.js";
import { BreakDetectionError } from "../break-detection-error.js";
import { FfmpegStartError } from "../ffmpeg-start-error.js";

/**
 * What a program that starts another, such as `ionice` or a shell, exits with
 * when it cannot. FFmpeg itself ends with neither.
 */
const NOT_STARTED_CODES: readonly (number | null)[] = [126, 127];

/**
 * Runs one FFmpeg decode to its end and returns what it wrote to stdout.
 * Undefined means `stop` was aborted, which says nothing about the file; a stop
 * that came first starts nothing.
 * Rejects with a BreakDetectionError when the file could not be decoded, and
 * with an FfmpegStartError when FFmpeg never got as far as opening it.
 */
export async function runFfmpegDecode(
  args: string[],
  { ffmpegPath, spawner }: DecodeTools,
  stop: AbortController,
  options: ChildProcessOptions,
): Promise<Buffer | undefined> {
  if (stop.signal.aborted) return undefined;

  const { exit, stdout, stderrTail } = await runChildProcess(
    spawner,
    { command: ffmpegPath, args },
    stop,
    options,
  ).catch((cause: unknown) => {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new FfmpegStartError(detail, { cause });
  });
  // A stopped FFmpeg may still exit cleanly, with only part of its output.
  if (stop.signal.aborted) return undefined;
  const failure = describeFailedExit("FFmpeg", exit, stderrTail);
  if (failure === undefined) return stdout;
  throw NOT_STARTED_CODES.includes(exit.code)
    ? new FfmpegStartError(failure)
    : new BreakDetectionError(failure);
}
