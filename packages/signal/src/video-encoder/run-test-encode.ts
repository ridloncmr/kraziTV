import {
  OutputTail,
  STDERR_TAIL_LIMIT_BYTES,
  summarizeStderr,
  terminateProcess,
  type ProcessExit,
  type ProcessSpawner,
  type SpawnedProcess,
} from "@krazitv/process";

import type { TimerScheduler } from "../runtime/clock.js";
import type { SignalLogger } from "../runtime/signal-logger.js";
import type {
  CheckedHeight,
  EncoderCandidate,
  HardwareEncoder,
} from "./contracts.js";
import { buildTestEncodeArguments } from "./test-encode-arguments.js";

const TIME_LIMIT_MS = 5_000;
const TERMINATION_GRACE_MS = 1_000;
/** Times real time. Above 1, so an encoder that barely keeps up is not chosen. */
const MINIMUM_SPEED = 1.5;
/** Holds FFmpeg's last progress reports, each a few hundred bytes. */
const PROGRESS_TAIL_LIMIT_BYTES = 4 * 1024;

export type TestEncodeDependencies = {
  spawner: ProcessSpawner;
  timers: TimerScheduler;
  logger: SignalLogger;
  ffmpegPath: string;
};

type TestEncodeOutcome = Pick<EncoderCandidate, "status" | "detail">;

type Ending =
  | { kind: "exited"; exit: ProcessExit }
  | { kind: "spawn_failed"; cause: unknown }
  | { kind: "timed_out" }
  | { kind: "cancelled" };

/**
 * Encodes the test pattern once and judges the encoder at that size. Rejects
 * with the abort reason when cancelled. It settles only after its child has
 * closed or outlived SIGKILL, so checks never overlap on the graphics chip.
 */
export async function runTestEncode(
  encoder: HardwareEncoder,
  height: CheckedHeight,
  { spawner, timers, logger, ffmpegPath }: TestEncodeDependencies,
  signal: AbortSignal,
): Promise<TestEncodeOutcome> {
  signal.throwIfAborted();

  let child: SpawnedProcess;
  try {
    child = spawner.spawn({
      command: ffmpegPath,
      args: buildTestEncodeArguments(encoder, height),
    });
  } catch (cause) {
    return spawnFailure(cause);
  }
  const progress = new OutputTail(PROGRESS_TAIL_LIMIT_BYTES);
  const stderr = new OutputTail(STDERR_TAIL_LIMIT_BYTES);
  child.stdout.on("data", (chunk: Buffer) => progress.append(chunk));
  child.stderr.on("data", (chunk: Buffer) => stderr.append(chunk));

  const ending = await firstEnding(child, timers, signal);
  if (ending.kind === "timed_out" || ending.kind === "cancelled") {
    const { closed } = await terminateProcess(child, {
      graceMs: TERMINATION_GRACE_MS,
      timers,
    });
    if (!closed) {
      logger.error("FFmpeg did not close after a video encoder check", {
        encoder: encoder.name,
        height,
      });
    }
  }
  // A cancellation wins even over an exit it raced, so its result is never used.
  signal.throwIfAborted();

  if (ending.kind === "spawn_failed") return spawnFailure(ending.cause);
  if (ending.kind !== "exited") {
    return {
      status: "timed_out",
      detail: `did not finish within ${TIME_LIMIT_MS / 1_000} seconds`,
    };
  }
  return judgeExit(ending.exit, progress.bytes(), stderr.bytes());
}

/** Waits for the child, its time limit, or cancellation, whichever is first. */
function firstEnding(
  child: SpawnedProcess,
  timers: TimerScheduler,
  signal: AbortSignal,
): Promise<Ending> {
  return new Promise((resolve) => {
    const finish = (ending: Ending): void => {
      deadline.cancel();
      signal.removeEventListener("abort", onAbort);
      resolve(ending);
    };
    const onAbort = (): void => finish({ kind: "cancelled" });
    const deadline = timers.setTimeout(
      () => finish({ kind: "timed_out" }),
      TIME_LIMIT_MS,
    );
    signal.addEventListener("abort", onAbort, { once: true });
    void child.exited.then(
      (exit) => finish({ kind: "exited", exit }),
      (cause: unknown) => finish({ kind: "spawn_failed", cause }),
    );
  });
}

/** Passes only a clean exit that FFmpeg itself reports as fast enough. */
function judgeExit(
  exit: ProcessExit,
  progress: Buffer,
  stderr: Buffer,
): TestEncodeOutcome {
  if (exit.code !== 0) {
    return {
      status: "failed",
      detail:
        summarizeStderr(stderr) ??
        `FFmpeg ended with ${exit.signal ?? `code ${exit.code}`}`,
    };
  }
  const speed = lastReportedSpeed(progress);
  if (speed === undefined) {
    return { status: "failed", detail: "FFmpeg reported no encoding speed" };
  }
  return {
    status: speed >= MINIMUM_SPEED ? "works" : "too_slow",
    detail: `${speed} times real time`,
  };
}

/**
 * Reads the speed from FFmpeg's final progress report, which covers the whole
 * encode. FFmpeg starts timing once it has opened its input and device, so
 * launching it never counts against the encoder. It pads short values with a
 * space, writes `N/A` before it has one, and uses an exponent from 1000 up.
 */
function lastReportedSpeed(progress: Buffer): number | undefined {
  const reports = progress.toString("utf8").matchAll(/^speed=\s*([\d.e+]+)x/gm);
  const speed = Number([...reports].at(-1)?.[1]);
  return Number.isFinite(speed) ? speed : undefined;
}

/** Reports an FFmpeg that never ran, such as a wrong `FFMPEG_PATH`. */
function spawnFailure(cause: unknown): TestEncodeOutcome {
  const reason = cause instanceof Error ? cause.message : String(cause);
  return { status: "failed", detail: `FFmpeg could not be started: ${reason}` };
}
