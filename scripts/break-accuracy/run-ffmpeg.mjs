// Runs FFmpeg for the scripts here that draw frames or make clips.

import { execFileSync } from "node:child_process";

/** Runs FFmpeg to its end, and stops the script if it fails. */
export function runFfmpeg(args) {
  execFileSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", ...args],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
}
