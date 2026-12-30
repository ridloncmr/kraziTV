import type { ProcessExit, ProcessSpawner } from "@krazitv/process";

import { describeFailedExit } from "../../child-process/describe-failed-exit.js";
import { isNotStartedExit } from "../../child-process/is-not-started-exit.js";
import {
  runChildProcess,
  type StopReason,
} from "../../child-process/run-child-process.js";
import { MediaProbeError } from "../media-probe-error.js";

/** What one ffprobe run needs. */
export interface FfprobeTools {
  ffprobePath: string;
  spawner: ProcessSpawner;
  /** The budget whose end aborts `stop`, named in the timeout's message. */
  timeoutMs: number;
}

/**
 * Runs ffprobe and returns its output, rejecting with a MediaProbeError unless
 * it exited cleanly. The caller owns `stop`, because one budget may cover more
 * than this run, and may already have used it up.
 */
export async function runFfprobe(
  args: readonly string[],
  { ffprobePath, spawner, timeoutMs }: FfprobeTools,
  stop: AbortController,
): Promise<{ stdout: Buffer; stderrTail: Buffer }> {
  if (stop.signal.aborted) {
    throw stopError(stop.signal.reason as StopReason, timeoutMs);
  }
  const { exit, stdout, stderrTail } = await runChildProcess(
    spawner,
    { command: ffprobePath, args },
    stop,
  ).catch((cause: unknown) => {
    throw spawnError(cause);
  });

  const failure = exitFailure(stop.signal, exit, stderrTail, timeoutMs);
  if (failure !== undefined) throw failure;
  return { stdout, stderrTail };
}

/**
 * Returns the first reason a closed ffprobe produced no usable output, or
 * undefined for a clean exit. A stop this package requested wins over the
 * exit it caused, so a timeout is never reported as a signal.
 */
function exitFailure(
  stop: AbortSignal,
  exit: ProcessExit,
  stderrTail: Buffer,
  timeoutMs: number,
): MediaProbeError | undefined {
  if (stop.aborted) return stopError(stop.reason as StopReason, timeoutMs);
  const failure = describeFailedExit("ffprobe", exit, stderrTail);
  if (failure === undefined) return undefined;
  if (isNotStartedExit(exit)) return spawnError(failure);
  return new MediaProbeError(
    exit.signal === null ? "exited_with_error" : "terminated_by_signal",
    failure,
  );
}

/** Describes why an ffprobe run this package stopped did not produce metadata. */
export function stopError(
  reason: StopReason,
  timeoutMs: number,
): MediaProbeError {
  switch (reason) {
    case "timed_out":
      return new MediaProbeError(
        reason,
        `ffprobe timed out after ${timeoutMs} ms`,
      );
    case "cancelled":
      return new MediaProbeError(reason, "Probe was cancelled");
    case "output_limit_exceeded":
      return new MediaProbeError(reason, "ffprobe output exceeded 1 MiB");
  }
}

/** Words every ffprobe that could not be run alike, however that was noticed. */
export function spawnError(cause: unknown): MediaProbeError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new MediaProbeError(
    "spawn_failed",
    `ffprobe could not be started: ${detail}`,
    {
      cause,
    },
  );
}
