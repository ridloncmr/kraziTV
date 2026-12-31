import {
  describeFailedExit,
  DOES_NOT_WORK,
  doesProgramWork,
  isNotStartedExit,
  runChildProcess,
  type ChildProcessOptions,
  type ProcessSpawner,
} from "@krazitv/process";

import { explainNoAnswer } from "../../ffmpeg/process/run-ffmpeg-check.js";
import { ClipRenderError } from "./clip-render-error.js";

/** What FFmpeg exits with when it was told to stop, by a signal it caught. */
const STOPPED_EXIT_CODE = 255;

/** The FFmpeg a clip is made with. */
export type ClipRenderTools = {
  ffmpegPath: string;
  spawner: ProcessSpawner;
  /**
   * Asks FFmpeg for its version after it failed. It must not wait for a busy
   * drive, or a bad file would pass for an FFmpeg that does not work.
   */
  versionSpawner: ProcessSpawner;
};

/**
 * Runs one FFmpeg to its end, and settles only once it has closed. Rejects with
 * a ClipRenderError that says whether the clip or FFmpeg is at fault. After an
 * abort of `stop` the outcome means nothing, so the caller asks about that first.
 */
export async function runClipFfmpeg(
  args: readonly string[],
  { ffmpegPath, spawner, versionSpawner }: ClipRenderTools,
  stop: AbortController,
  redactions: readonly string[],
  options?: ChildProcessOptions,
): Promise<void> {
  const { exit, stderrTail } = await runChildProcess(
    spawner,
    { command: ffmpegPath, args },
    stop,
    options,
  ).catch((cause: unknown) => {
    throw new ClipRenderError(
      false,
      explainNoAnswer({ kind: "spawn_failed", cause }),
      { cause },
    );
  });
  const failure = describeFailedExit("FFmpeg", exit, stderrTail, redactions);
  if (failure === undefined || stop.signal.aborted) return;
  // A signal is a crash, or the system out of memory. The same crash has hit
  // good files, so it is not held against the clip. Nor is a stop from outside,
  // such as one sent to every process of the server.
  if (
    exit.signal !== null ||
    exit.code === STOPPED_EXIT_CODE ||
    isNotStartedExit(exit)
  ) {
    throw new ClipRenderError(false, failure);
  }
  const works = await doesProgramWork(
    "ffmpeg",
    ffmpegPath,
    versionSpawner,
    stop.signal,
  );
  throw new ClipRenderError(
    works,
    works ? failure : `FFmpeg: ${DOES_NOT_WORK} (${failure})`,
  );
}
