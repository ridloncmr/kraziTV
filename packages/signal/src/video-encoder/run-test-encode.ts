import { summarizeStderr, type ProcessExit } from "@krazitv/process";

import {
  FFMPEG_CHECK_LIMIT_MS,
  runFfmpegCheck,
  type FfmpegCheckDependencies,
} from "../ffmpeg/process/run-ffmpeg-check.js";
import type {
  CheckedHeight,
  EncoderCandidate,
  HardwareEncoder,
} from "./contracts.js";
import { buildTestEncodeArguments } from "./test-encode-arguments.js";

/** Times real time. Above 1, so an encoder that barely keeps up is not chosen. */
const MINIMUM_SPEED = 1.5;

type TestEncodeOutcome = Pick<EncoderCandidate, "status" | "detail">;

/**
 * Encodes the test pattern once and judges the encoder at that size. Rejects
 * with the abort reason when cancelled. It settles only after its child has
 * closed or outlived SIGKILL, so checks never overlap on the graphics chip.
 */
export async function runTestEncode(
  encoder: HardwareEncoder,
  height: CheckedHeight,
  dependencies: FfmpegCheckDependencies,
  signal: AbortSignal,
): Promise<TestEncodeOutcome> {
  const ending = await runFfmpegCheck(
    buildTestEncodeArguments(encoder, height),
    dependencies,
    signal,
  );
  if (ending.kind === "spawn_failed") return spawnFailure(ending.cause);
  if (ending.kind !== "exited") {
    return {
      status: "timed_out",
      detail: `did not finish within ${FFMPEG_CHECK_LIMIT_MS / 1_000} seconds`,
    };
  }
  return judgeExit(ending.exit, ending.stdout, ending.stderr);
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
