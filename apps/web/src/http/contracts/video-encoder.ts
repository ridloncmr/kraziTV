/** What programs encode with, as the owner chooses it for the whole server. */
export type VideoEncoderChoice = "auto" | "software";

/**
 * `GET` and `PUT /settings/video-encoder`, and the answer of its test: the
 * owner's choice beside what kraziTV found.
 */
export interface VideoEncoderReport {
  choice: VideoEncoderChoice;
  /** What programs encode with now, under the saved choice; null means the processor. */
  active: "h264_vaapi" | "h264_nvenc" | null;
  /** The largest size a channel airs at now. */
  maxCeiling: 1080 | 1440 | 2160;
  /** A check is running; the rest is still what the last one found. */
  checking: boolean;
  /** The graphics chip kept failing, so programs use the processor until the next check. */
  disabledAfterFailure: boolean;
  /** Every encoder the last check tried, whatever the choice; empty before the first. */
  candidates: {
    name: "h264_vaapi" | "h264_nvenc";
    status: "works" | "too_slow" | "timed_out" | "failed";
    /** For logs: FFmpeg's own line, never the owner's words. */
    detail: string;
  }[];
}
