import {
  OutputTail,
  STDERR_TAIL_LIMIT_BYTES,
  terminateProcess,
  type ProcessExit,
  type ProcessSpawner,
  type SpawnedProcess,
} from "@krazitv/process";

import type { TimerScheduler } from "../../runtime/clock.js";
import type { SignalLogger } from "../../runtime/signal-logger.js";

/** How long one check may take before FFmpeg is stopped. */
export const FFMPEG_CHECK_LIMIT_MS = 5_000;
const TERMINATION_GRACE_MS = 1_000;
/** Holds FFmpeg's last progress reports, each a few hundred bytes. */
const STDOUT_TAIL_LIMIT_BYTES = 4 * 1024;

export type FfmpegCheckDependencies = {
  spawner: ProcessSpawner;
  timers: TimerScheduler;
  logger: SignalLogger;
  ffmpegPath: string;
};

/** How a check's FFmpeg ended, with the last of what it wrote. */
type FfmpegCheckEnding =
  | { kind: "exited"; exit: ProcessExit; stdout: Buffer; stderr: Buffer }
  | { kind: "spawn_failed"; cause: unknown }
  | { kind: "timed_out" };

type Ending =
  | { kind: "exited"; exit: ProcessExit }
  | Exclude<FfmpegCheckEnding, { kind: "exited" }>
  | { kind: "cancelled" };

/**
 * Runs FFmpeg once to learn what it can do here, within a time limit. Rejects
 * with the abort reason when cancelled. It settles only after its child has
 * closed or outlived SIGKILL, so checks run in turn never overlap.
 */
export async function runFfmpegCheck(
  args: readonly string[],
  { spawner, timers, logger, ffmpegPath }: FfmpegCheckDependencies,
  signal?: AbortSignal,
): Promise<FfmpegCheckEnding> {
  signal?.throwIfAborted();

  let child: SpawnedProcess;
  try {
    child = spawner.spawn({ command: ffmpegPath, args });
  } catch (cause) {
    return { kind: "spawn_failed", cause };
  }
  const stdout = new OutputTail(STDOUT_TAIL_LIMIT_BYTES);
  const stderr = new OutputTail(STDERR_TAIL_LIMIT_BYTES);
  child.stdout.on("data", (chunk: Buffer) => stdout.append(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.append(chunk));

  const ending = await firstEnding(child, timers, signal);
  if (ending.kind === "timed_out" || ending.kind === "cancelled") {
    const { closed } = await terminateProcess(child, {
      graceMs: TERMINATION_GRACE_MS,
      timers,
    });
    if (!closed) logger.error("FFmpeg did not close after a check", { args });
  }
  // A cancellation wins even over an exit it raced, so its result is never used.
  signal?.throwIfAborted();

  if (ending.kind === "exited") {
    return { ...ending, stdout: stdout.bytes(), stderr: stderr.bytes() };
  }
  return ending.kind === "spawn_failed" ? ending : { kind: "timed_out" };
}

/** Says why FFmpeg gave no answer, for the log and the encoder check's result. */
export function explainNoAnswer(
  ending: Exclude<FfmpegCheckEnding, { kind: "exited" }>,
): string {
  if (ending.kind === "timed_out") {
    return `did not finish within ${FFMPEG_CHECK_LIMIT_MS / 1_000} seconds`;
  }
  const { cause } = ending;
  const reason = cause instanceof Error ? cause.message : String(cause);
  return `FFmpeg could not be started: ${reason}`;
}

/** Waits for the child, its time limit, or cancellation, whichever is first. */
function firstEnding(
  child: SpawnedProcess,
  timers: TimerScheduler,
  signal: AbortSignal | undefined,
): Promise<Ending> {
  return new Promise((resolve) => {
    const finish = (ending: Ending): void => {
      deadline.cancel();
      signal?.removeEventListener("abort", onAbort);
      resolve(ending);
    };
    const onAbort = (): void => finish({ kind: "cancelled" });
    const deadline = timers.setTimeout(
      () => finish({ kind: "timed_out" }),
      FFMPEG_CHECK_LIMIT_MS,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    void child.exited.then(
      (exit) => finish({ kind: "exited", exit }),
      (cause: unknown) => finish({ kind: "spawn_failed", cause }),
    );
  });
}
