import {
  DEEP_SILENCE_DB,
  MIN_DEEP_SILENCE_MS,
  MIN_SILENCE_MS,
  SILENCE_DB,
} from "../detection-thresholds.js";

/**
 * Builds the one decode of a file's first audio stream that
 * `parseSoundReport` reads. `silencedetect` cannot label its own log lines, so
 * each detector's results are printed by an `ametadata` named for it, and the
 * first detector's are deleted before the second runs. `info` logging carries
 * them; the picture is never decoded.
 */
export function buildSoundArguments(path: string): string[] {
  const filters = [
    `silencedetect=n=${SILENCE_DB}dB:d=${MIN_SILENCE_MS / 1_000}`,
    "ametadata@quiet=mode=print",
    "ametadata=mode=delete",
    `silencedetect=n=${DEEP_SILENCE_DB}dB:d=${MIN_DEEP_SILENCE_MS / 1_000}`,
    "ametadata@deep=mode=print",
    "ebur128=framelog=quiet",
  ];
  return [
    ...["-nostdin", "-nostats", "-v", "info"],
    ...["-i", path, "-map", "0:a:0", "-af", filters.join(",")],
    ...["-f", "null", "-"],
  ];
}
