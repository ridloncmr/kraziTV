import { spawnSync } from "node:child_process";

/** The FFmpeg the opt-in integration suites run. */
export const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";

/**
 * Runs real FFmpeg to its end, usually to write a fixture. A missing or failing
 * one stops the suite loudly, because running it is the explicit opt-in.
 */
export function runFfmpeg(
  args: readonly string[],
  failure = "FFmpeg could not generate a fixture",
): void {
  const result = spawnSync(
    ffmpegPath,
    ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args],
    { encoding: "utf8", shell: false, windowsHide: true },
  );
  if (result.error || result.status !== 0) {
    throw new Error(
      `${failure}: ${result.stderr?.trim() || result.error?.message}`,
      { cause: result.error },
    );
  }
}
