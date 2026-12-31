import { BreakDetectionError } from "./break-detection-error.js";

/**
 * FFmpeg could not be run at all, or is damaged and could get through no file,
 * so nothing is known about this one. A type of its own, so a caller need not
 * hold it against the file.
 */
export class FfmpegStartError extends BreakDetectionError {
  /** Words every such failure alike, whoever noticed it. */
  constructor(detail: string, options?: ErrorOptions) {
    super(`FFmpeg could not be started: ${detail}`, options);
    this.name = "FfmpegStartError";
  }
}
