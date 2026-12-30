import { FfmpegStartError, MediaProbeError } from "@krazitv/media";

/**
 * Whether a check failed because FFmpeg, or the ffprobe that comes with it,
 * could not be run at all or is itself damaged. The next file would most likely fare the same, so it
 * is no fault of this one.
 */
export function isStartFailure(error: unknown): boolean {
  return (
    error instanceof FfmpegStartError ||
    (error instanceof MediaProbeError && error.code === "spawn_failed")
  );
}
