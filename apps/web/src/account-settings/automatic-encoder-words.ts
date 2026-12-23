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
 * saved too. Before the first check ends, and once the graphics chip is off
 * for failing, it claims nothing about the chip.
 */
export function automaticEncoderWords({
  candidates,
  disabledAfterFailure,
}: VideoEncoderReport): string {
  if (disabledAfterFailure || candidates.length === 0) return USES_PROCESSOR;
  const found = candidates.find((candidate) => candidate.status === "works");
  return found
    ? FOUND_WORDS[found.name]
    : "no graphics chip found that can encode, so it uses the processor";
}
