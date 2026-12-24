import type { VideoEncoderReport } from "../http/contracts/video-encoder.js";

/**
 * Whether the check found a graphics chip but none that keeps up, which must
 * not read as no chip found. One whose test ran out of time counts: it was
 * there, and could not encode the test in time.
 */
export function isFoundChipTooSlow(
  candidates: VideoEncoderReport["candidates"],
): boolean {
  return (
    candidates.every(({ status }) => status !== "works") &&
    candidates.some(
      ({ status }) => status === "too_slow" || status === "timed_out",
    )
  );
}
