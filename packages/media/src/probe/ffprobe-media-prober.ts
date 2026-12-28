import type { Stats } from "node:fs";

import {
  assertPositiveSafeInteger,
  type ProcessSpawner,
} from "@krazitv/process";

import type { StopReason } from "../child-process/run-child-process.js";
import type {
  FileStamp,
  MediaProbeOptions,
  MediaProbeResult,
  MediaProber,
  VideoFacts,
} from "./contracts.js";
import { buildFfprobeArguments } from "./ffprobe/ffprobe-arguments.js";
import { parseFfprobeOutput } from "./ffprobe/parse-ffprobe-output.js";
import { runFfprobe, stopError } from "./ffprobe/run-ffprobe.js";
import { detectFieldOrder } from "./interlacing/detect-field-order.js";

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
      const { stdout } = await runFfprobe(
        buildFfprobeArguments(path),
        {
          ffprobePath: this.ffprobePath,
          spawner: this.spawner,
          timeoutMs: this.timeoutMs,
        },
        stop,
      );
      const facts = parseFfprobeOutput(stdout.toString("utf8"));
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
