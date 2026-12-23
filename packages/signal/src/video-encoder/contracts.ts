/**
 * A hardware H.264 encoder FFmpeg can use. VAAPI needs the render node it
 * encodes on; NVENC finds the NVIDIA GPU itself.
 */
export type HardwareEncoder =
  { name: "h264_vaapi"; device: string } | { name: "h264_nvenc" };

/** A frame height the encoder check measures, and so a ceiling it can allow. */
export type CheckedHeight = 1080 | 1440 | 2160;

/** Why programs encode in software. */
export type SoftwareReason =
  /** The owner chose the processor. */
  | "software_only"
  /** No check has found a hardware encoder that works. */
  | "none_found"
  /** A hardware process failed, so its item gets one more try (ADR 0023). */
  | "retry"
  /** Hardware kept failing on files that software could encode. */
  | "disabled_after_failure";

/** What programs encode with now, and up to which ceiling. */
export type CurrentEncoder =
  | { hardware: HardwareEncoder; maxCeiling: CheckedHeight }
  | { hardware: null; because: SoftwareReason };

/** The encoder until a check finds better, or where none is ever run. */
export const SOFTWARE_ENCODER: CurrentEncoder = {
  hardware: null,
  because: "none_found",
};

/**
 * Where signal sessions report what tells a failing encoder from bad files:
 * FFmpeg's messages differ by driver, so only outcomes count (ADR 0023).
 */
export type EncoderEvidence = {
  /** A hardware process produced usable output. */
  recordHardwareReady(): void;
  /** A hardware process failed on a file its software retry could encode. */
  recordSoftwareRetryReady(): void;
};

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
