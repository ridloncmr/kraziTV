import type { VideoEncoderReport } from "../http/contracts/video-encoder.js";

/** The text beside **Software only**, and beside **Automatic** when it comes to the same. */
export const USES_PROCESSOR = "uses the processor";

const FOUND_WORDS = {
  h264_vaapi: "uses the graphics chip (VAAPI), found on this computer",
  h264_nvenc:
    "uses the NVIDIA graphics card (experimental), found on this computer",
} as const;

/**
 * What **Automatic** does on this computer. Read from what the check found,
 * not from the encoder in use, so it is true while **Software only** is
 * saved too. A result, and a chip turned off for failing, stand until a new
 * check ends, so a check only shows here before the first result. A chip
 * whose test ran out of time is called too slow: it was found, and could not
 * encode the test in time.
 */
export function automaticEncoderWords({
  candidates,
  checking,
  disabledAfterFailure,
}: VideoEncoderReport): string {
  if (disabledAfterFailure)
    return "the graphics chip kept failing, so it uses the processor until you test it again";
  if (candidates.length === 0)
    return checking
      ? "checking for a graphics chip; uses the processor until then"
      : USES_PROCESSOR;
  const found = candidates.find((candidate) => candidate.status === "works");
  if (found) return FOUND_WORDS[found.name];
  const slow = candidates.some(
    ({ status }) => status === "too_slow" || status === "timed_out",
  );
  return slow
    ? "the graphics chip found is too slow, so it uses the processor"
    : "no graphics chip found that can encode, so it uses the processor";
}
