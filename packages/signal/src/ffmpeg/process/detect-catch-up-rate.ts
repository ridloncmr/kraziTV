import { summarizeStderr } from "@krazitv/process";

import { CATCH_UP_ARGUMENTS } from "../packaging/arguments/ffmpeg-arguments.js";
import {
  explainNoAnswer,
  runFfmpegCheck,
  type FfmpegCheckDependencies,
} from "./run-ffmpeg-check.js";

/**
 * Whether this FFmpeg takes the catch-up speed a program needs from FFmpeg 8
 * on. Older ones refuse the option and fail the whole command, so it is tried
 * once rather than read from a version, which a custom build can word its own
 * way. Any failure answers no: a program that may lose its end is better than
 * one that never starts.
 */
export async function detectCatchUpRate(
  dependencies: FfmpegCheckDependencies,
): Promise<boolean> {
  const ending = await runFfmpegCheck(
    [
      ...["-hide_banner", "-nostdin", "-loglevel", "error"],
      ...["-re", ...CATCH_UP_ARGUMENTS],
      // Shorter than the half second `-re` reads at once, so nothing waits.
      ...["-f", "lavfi", "-i", "anullsrc", "-t", "0.1", "-f", "null", "-"],
    ],
    dependencies,
  );
  if (ending.kind !== "exited") {
    // FFmpeg 8 may be here all the same, and is not asked again until a restart.
    dependencies.logger.warn("signal_catch_up_rate_check_failed", {
      hasCatchUpRate: false,
      detail: explainNoAnswer(ending),
    });
    return false;
  }
  const hasCatchUpRate = ending.exit.code === 0;
  dependencies.logger.info("signal_catch_up_rate_checked", {
    hasCatchUpRate,
    // An old FFmpeg says it does not know the option; anything else is news.
    ...(!hasCatchUpRate && { detail: summarizeStderr(ending.stderr) }),
  });
  return hasCatchUpRate;
}
