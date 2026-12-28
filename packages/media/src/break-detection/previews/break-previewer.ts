import type { DecodeTools } from "../../child-process/contracts.js";
import type { StopReason } from "../../child-process/run-child-process.js";
import { DriveCallLimit } from "../../drive-calls/drive-call-limit.js";
import { BreakDetectionError } from "../break-detection-error.js";
import type { TimeSpan } from "../contracts.js";
import { runFfmpegDecode } from "../decoding/run-ffmpeg-decode.js";
import {
  buildClipArguments,
  buildFrameArguments,
} from "./preview-arguments.js";

/** Few, since a channel on the air and a break scan share the processor. */
const MAX_PREVIEWS = 2;
/** Long enough for a clip of a 4K file, so only a stuck drive meets it. */
const PREVIEW_TIMEOUT_MS = 60_000;
/** Above any clip at the capped bit rate; one minute is about 16 MB. */
const PREVIEW_LIMIT_BYTES = 32 * 1024 * 1024;

/**
 * Shows the owner a file around a break, by running FFmpeg when asked and
 * keeping nothing. At most two run at once, and more wait their turn. One
 * instance must serve the whole process for that limit to mean anything.
 *
 * Every preview settles only once its FFmpeg has closed. It is undefined when
 * the caller's `signal` ended it, and rejects with a reason only the log should
 * show when it could not be made.
 */
export class BreakPreviewer {
  readonly #tools: DecodeTools;
  // Each place is one FFmpeg reading a media drive.
  readonly #places = new DriveCallLimit(MAX_PREVIEWS);
  readonly #closing = new AbortController();

  /** Takes the FFmpeg to run; its spawner decides the priority. */
  constructor(tools: DecodeTools) {
    this.#tools = tools;
  }

  /** Makes a JPEG of the first frame shown at or after an instant. */
  frame(
    path: string,
    atMs: number,
    signal: AbortSignal,
  ): Promise<Buffer | undefined> {
    return this.#make(buildFrameArguments(path, atMs), signal);
  }

  /** Makes an MP4 of one stretch, shorter when the file ends first. */
  clip(
    path: string,
    stretch: TimeSpan,
    signal: AbortSignal,
  ): Promise<Buffer | undefined> {
    return this.#make(buildClipArguments(path, stretch), signal);
  }

  /** Stops every preview, waiting ones included, and refuses new ones. */
  shutdown(): void {
    this.#closing.abort();
  }

  /** Runs one FFmpeg once there is a place for it. */
  async #make(
    args: string[],
    signal: AbortSignal,
  ): Promise<Buffer | undefined> {
    const ended = AbortSignal.any([signal, this.#closing.signal]);
    try {
      return await this.#places.run(() => this.#run(args, ended), {
        signal: ended,
      });
    } catch (error) {
      if (signal.aborted) return undefined;
      throw error;
    }
  }

  /** Runs one FFmpeg within its limits; rejects when it was stopped. */
  async #run(args: string[], ended: AbortSignal): Promise<Buffer> {
    const stop = new AbortController();
    const cancel = () => stop.abort("cancelled" satisfies StopReason);
    ended.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(
      () => stop.abort("timed_out" satisfies StopReason),
      PREVIEW_TIMEOUT_MS,
    );
    try {
      const preview = await runFfmpegDecode(args, this.#tools, stop, {
        stdoutLimitBytes: PREVIEW_LIMIT_BYTES,
      });
      if (preview === undefined) {
        throw new BreakDetectionError(
          `The preview was stopped: ${stop.signal.reason}`,
        );
      }
      // Only a frame can be empty here; FFmpeg itself fails an empty clip.
      if (preview.length === 0) {
        throw new BreakDetectionError("The file has no picture there");
      }
      return preview;
    } finally {
      clearTimeout(timer);
      ended.removeEventListener("abort", cancel);
    }
  }
}
