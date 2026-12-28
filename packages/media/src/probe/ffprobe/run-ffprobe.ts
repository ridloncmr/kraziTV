import {
  summarizeStderr,
  type ProcessExit,
  type ProcessSpawner,
} from "@krazitv/process";

import { MediaProbeError } from "../media-probe-error.js";
import { runProbeProcess, type StopReason } from "../run-probe-process.js";

/** What one ffprobe run needs. */
interface FfprobeTools {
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
  const { exit, stdout, stderrTail } = await runProbeProcess(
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
  if (exit.signal !== null) {
    return new MediaProbeError(
      "terminated_by_signal",
      withStderrSummary(`ffprobe was terminated by ${exit.signal}`, stderrTail),
    );
  }
  if (exit.code !== 0) {
    return new MediaProbeError(
      "exited_with_error",
      withStderrSummary(`ffprobe exited with code ${exit.code}`, stderrTail),
    );
  }
  return undefined;
}

/** Appends ffprobe's last meaningful diagnostic line; the error bounds its length. */
function withStderrSummary(message: string, stderrTail: Buffer): string {
  const summary = summarizeStderr(stderrTail);
  return summary === undefined ? message : `${message}: ${summary}`;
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

/** Normalizes synchronous and asynchronous spawn failures alike. */
function spawnError(cause: unknown): MediaProbeError {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return new MediaProbeError(
    "spawn_failed",
    `ffprobe could not be started: ${detail}`,
    {
      cause,
    },
  );
}
