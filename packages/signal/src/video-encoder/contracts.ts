/**
 * A hardware H.264 encoder FFmpeg can use. VAAPI needs the render node it
 * encodes on; NVENC finds the NVIDIA GPU itself.
 */
export type HardwareEncoder =
  { name: "h264_vaapi"; device: string } | { name: "h264_nvenc" };

/** A frame height the encoder check measures, and so a ceiling it can allow. */
export type CheckedHeight = 1080 | 1440 | 2160;

/** What the last check learned about one candidate, worded for an owner or a log. */
export type EncoderCandidate = {
  name: HardwareEncoder["name"];
  status: "works" | "too_slow" | "timed_out" | "failed";
  detail: string;
};

/** What a completed encoder check found. */
export type EncoderCheckResult = {
  /** Null when no hardware encoder passed, so programs encode in software. */
  encoder: HardwareEncoder | null;
  /** 1080 without hardware, since only a measured encoder is offered more. */
  maxCeiling: CheckedHeight;
  /** Every candidate tried, in order; trying stops at the first that works. */
  candidates: readonly EncoderCandidate[];
};
