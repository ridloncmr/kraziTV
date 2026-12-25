import type { Stats } from "node:fs";

import {
  assertPositiveSafeInteger,
  summarizeStderr,
  type ProcessExit,
  type ProcessSpawner,
} from "@krazitv/process";

import type {
  FileStamp,
  MediaProbeOptions,
  MediaProbeResult,
  MediaProber,
  VideoFacts,
} from "./contracts.js";
import { buildFfprobeArguments } from "./ffprobe/ffprobe-arguments.js";
import { parseFfprobeOutput } from "./ffprobe/parse-ffprobe-output.js";
import { detectFieldOrder } from "./interlacing/detect-field-order.js";
import { MediaProbeError } from "./media-probe-error.js";
import { runProbeProcess, type StopReason } from "./run-probe-process.js";

export interface FfprobeMediaProberOptions {
  /** Executable to spawn; the server resolves `FFPROBE_PATH` before this point. */
  ffprobePath: string;
  /** Decodes a sample when a header is silent; resolved from `FFMPEG_PATH`. */
  ffmpegPath: string;
  /**
   * Positive whole-millisecond budget for one whole probe: reading the file's
   * state, ffprobe, and any interlace detection.
   */
  timeoutMs: number;
  spawner: ProcessSpawner;
  /** Reads the file's size and modified time; Node's `stat` in production. */
  stat: (path: string) => Promise<Pick<Stats, "size" | "mtimeMs">>;
}

/**
 * Inspects one media file with ffprobe, then with FFmpeg when its header does
 * not say whether it is interlaced. Every probe is bounded in time and output,
 * and never settles while its child is still running, so a caller's
 * concurrency slot always reflects a real process.
 */
export class FfprobeMediaProber implements MediaProber {
  private readonly ffprobePath: string;
  private readonly ffmpegPath: string;
  private readonly timeoutMs: number;
  private readonly spawner: ProcessSpawner;
  private readonly stat: FfprobeMediaProberOptions["stat"];

  /** Validates limits up front so a bad configuration fails at startup. */
  constructor(options: FfprobeMediaProberOptions) {
    if (options.ffprobePath === "") {
      throw new RangeError("ffprobePath must not be empty");
    }
    if (options.ffmpegPath === "") {
      throw new RangeError("ffmpegPath must not be empty");
    }
    assertPositiveSafeInteger(options.timeoutMs, "timeoutMs");

    this.ffprobePath = options.ffprobePath;
    this.ffmpegPath = options.ffmpegPath;
    this.timeoutMs = options.timeoutMs;
    this.spawner = options.spawner;
    this.stat = options.stat;
  }

  /**
   * Probes one file. Rejects with a MediaProbeError whose message is safe to
   * store as the catalog item's probe error. One stop covers every step, so
   * the timeout bounds the whole probe and a cancel reaches whichever step is
   * running.
   */
  async probe(
    path: string,
    options: MediaProbeOptions = {},
  ): Promise<MediaProbeResult> {
    const { signal } = options;
    if (signal?.aborted) throw stopError("cancelled", this.timeoutMs);

    const stop = new AbortController();
    const onAbort = (): void => stop.abort("cancelled" satisfies StopReason);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timeoutTimer = setTimeout(
      () => stop.abort("timed_out" satisfies StopReason),
      this.timeoutMs,
    );
    try {
      // Read first, so a file that changes while ffprobe runs looks changed to
      // the next scan rather than already probed.
      const fileStamp = await this.readFileStamp(path, stop.signal);
      const { savedResult } = options;
      if (
        savedResult !== undefined &&
        !stop.signal.aborted &&
        isUnchanged(savedResult, fileStamp)
      ) {
        return savedResult;
      }
      const facts = await this.runFfprobe(path, stop);
      const result = await this.resolveFieldOrder(
        path,
        { ...facts, ...fileStamp },
        options.storedDetection,
        stop,
      );
      // Detection swallows its own failures, but a cancelled probe must reject.
      if (signal?.aborted) throw stopError("cancelled", this.timeoutMs);
      return result;
    } finally {
      clearTimeout(timeoutTimer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * Reads the file's size and modified time. A failure leaves them unknown
   * instead of failing the probe, because ffprobe itself reports an unreadable
   * file with a better reason. A stop ends the wait too, since a dead network
   * share can hold `stat` forever.
   */
  private async readFileStamp(
    path: string,
    signal: AbortSignal,
  ): Promise<FileStamp> {
    try {
      const { size, mtimeMs } = await Promise.race([
        this.stat(path),
        rejectOnAbort(signal),
      ]);
      return { fileSize: size, fileModifiedAt: Math.trunc(mtimeMs) };
    } catch {
      return { fileSize: null, fileModifiedAt: null };
    }
  }

  /** Runs ffprobe and parses its facts, rejecting unless it exited cleanly. */
  private async runFfprobe(
    path: string,
    stop: AbortController,
  ): Promise<ReturnType<typeof parseFfprobeOutput>> {
    // An earlier step may have used up the budget or been cancelled.
    if (stop.signal.aborted) {
      throw stopError(stop.signal.reason as StopReason, this.timeoutMs);
    }
    const { exit, stdout, stderrTail } = await runProbeProcess(
      this.spawner,
      { command: this.ffprobePath, args: buildFfprobeArguments(path) },
      stop,
    ).catch((cause: unknown) => {
      throw spawnError(cause);
    });

    const failure = exitFailure(stop.signal, exit, stderrTail, this.timeoutMs);
    if (failure !== undefined) throw failure;
    return parseFfprobeOutput(stdout.toString("utf8"));
  }

  /**
   * Fills in a field order the header left out, from the stored detection when
   * the file has not changed since, else from a decode. Without a readable
   * video block there is nowhere to record an answer, so nothing is decoded. A
   * failed decode forgets the file's state, so the next scan tries again.
   */
  private async resolveFieldOrder(
    path: string,
    result: MediaProbeResult,
    stored: MediaProbeOptions["storedDetection"],
    stop: AbortController,
  ): Promise<MediaProbeResult> {
    const { video, fileSize, fileModifiedAt } = result;
    if (video === null || video.fieldOrder !== null) return result;
    if (
      stored !== undefined &&
      isUnchanged(stored, { fileSize, fileModifiedAt })
    ) {
      return { ...result, video: withDetection(video, stored.fieldOrder) };
    }

    const detected = await detectFieldOrder(
      path,
      result,
      { ffmpegPath: this.ffmpegPath, spawner: this.spawner },
      stop,
    );
    return detected === undefined
      ? { ...result, fileSize: null, fileModifiedAt: null }
      : { ...result, video: withDetection(video, detected) };
  }
}

/** Whether a file still has the state it was read in; an unknown state never matches. */
function isUnchanged(earlier: FileStamp, now: FileStamp): boolean {
  return (
    now.fileSize !== null &&
    now.fileModifiedAt !== null &&
    earlier.fileSize === now.fileSize &&
    earlier.fileModifiedAt === now.fileModifiedAt
  );
}

/** Records what the picture showed; an unclear picture has no source either. */
function withDetection(
  video: VideoFacts,
  fieldOrder: VideoFacts["fieldOrder"],
): VideoFacts {
  return {
    ...video,
    fieldOrder,
    fieldOrderSource: fieldOrder === null ? null : "detected",
  };
}

/** Rejects once the signal aborts, so a step that cannot be cancelled can be abandoned. */
function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener(
      "abort",
      () => reject(new Error("The probe was stopped")),
      {
        once: true,
      },
    );
  });
}

/**
 * Returns the first reason a closed probe produced no usable output, or
 * undefined for a clean exit. A stop this adapter requested wins over the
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

/** Describes why a probe this adapter stopped did not produce metadata. */
function stopError(reason: StopReason, timeoutMs: number): MediaProbeError {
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
