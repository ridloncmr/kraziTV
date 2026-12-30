import type { DecodeTools } from "../../child-process/contracts.js";
import {
  DOES_NOT_WORK,
  doesProgramWork,
} from "../../child-process/does-program-work.js";
import { describeFailedExit } from "../../child-process/describe-failed-exit.js";
import { isNotStartedExit } from "../../child-process/is-not-started-exit.js";
import {
  runChildProcess,
  type ChildProcessOptions,
} from "../../child-process/run-child-process.js";
import { BreakDetectionError } from "../break-detection-error.js";
import { FfmpegStartError } from "../ffmpeg-start-error.js";

/**
 * Runs one FFmpeg decode to its end and returns what it wrote to stdout.
 * Undefined means `stop` was aborted, which says nothing about the file; a stop
 * that came first starts nothing.
 * Rejects with a BreakDetectionError when the file could not be decoded, and
 * with an FfmpegStartError when FFmpeg itself is what does not work.
 */
export async function runFfmpegDecode(
  args: string[],
  { ffmpegPath, spawner, versionSpawner = spawner, onRunFailed }: DecodeTools,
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
  if (isNotStartedExit(exit)) throw new FfmpegStartError(failure);
  onRunFailed?.();
  const isFileAtFault = await doesProgramWork(
    "ffmpeg",
    ffmpegPath,
    versionSpawner,
    stop.signal,
  );
  if (stop.signal.aborted) return undefined;
  throw isFileAtFault
    ? new BreakDetectionError(failure)
    : new FfmpegStartError(`${DOES_NOT_WORK} (${failure})`);
}
