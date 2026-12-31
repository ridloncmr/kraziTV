// Wire shapes of what a channel is sending, as `GET /channels/:id/now` reports it.
import type { AudioFacts, Ratio, VideoFacts } from "./media.js";
import type { VideoEncoderReport } from "./video-encoder.js";

export interface BroadcastState {
  /** The runtime's own item, which for an instant may not be the schedule's. */
  item:
    | { type: "program"; sourceFacts: BroadcastFacts | null }
    | { type: "off_air" };
  /** How what airs now is encoded; the card's own plan while a stand-in airs. */
  plan: PackagingPlan;
  /** Why the Programming offline card covers the item; null while the item airs. */
  standIn: ItemFailure | null;
  /** The encoder setting now, which may have changed since the item was planned. */
  encoder: VideoEncoderReport;
}
/** Why a program could not air; `reason` narrows the code when kraziTV knows more. */
export interface ItemFailure {
  code: "media_unavailable" | "packaging_start_failed" | "packaging_failed";
  reason?: "premature_exit" | "item_readiness_timeout" | "output_stalled";
}
/** The file's facts the broadcast was planned from; null blocks as in `SourceFacts`. */
export interface BroadcastFacts {
  video: Omit<VideoFacts, "pixelFormat"> | null;
  audio: Pick<AudioFacts, "channels" | "channelLayout"> | null;
}
interface PackagingPlan {
  canvas: { width: number; height: number };
  frameRate: Ratio;
  /** The server also sends a chip's device path, left out because no screen may show it. */
  video:
    | { encoder: "libx264"; preset: string; crf: number }
    | { encoder: "h264_vaapi"; qp: number }
    | { encoder: "h264_nvenc"; preset: string; cq: number };
  /** Every rule that shaped the plan, in the order applied. */
  reasons: PlanReason[];
}
/** One rule kraziMorph applied to the item. */
export type PlanReason =
  /** `progressive` only when it stopped a deinterlace. */
  | { rule: "hint"; hint: "play_safe" | "shape" | "progressive" }
  /** `from` is the stored frame, `to` the size it shows at after any crop. */
  | { rule: "native_canvas"; from: string; to: string }
  | { rule: "native_frame_rate"; fps: string }
  | { rule: "default_frame_rate"; because: "fixed" | "unknown" | "too_low" }
  | { rule: "ceiling"; ceiling: number }
  | { rule: "ceiling_unavailable"; saved: number }
  | { rule: "fixed_canvas" }
  | { rule: "pillarbox" }
  | { rule: "unknown_facts"; fallback: "default_canvas" }
  | { rule: "no_video" }
  | { rule: "previous_item" }
  /** Given for a clip in a break. */
  | { rule: "show_canvas" }
  | { rule: "deinterlace"; because: "header" | "detected" | "hint" | "always" }
  /** The channel's logo is drawn in a corner. Never given for a card. */
  | { rule: "station_bug" }
  /** Never given for a card, which is always encoded by the processor. */
  | {
      rule: "encoder";
      name: PackagingPlan["video"]["encoder"];
      because:
        | "hardware"
        | "software_only"
        | "none_found"
        | "retry"
        | "disabled_after_failure";
    }
  | ({ rule: "quality" } & ({ crf: number } | { qp: number } | { cq: number }))
  | { rule: "effort"; preset: string }
  | { rule: "startup"; preset: "veryfast" }
  /** Given for a clip in a break with sound; `gainDb` is negative when lowered. */
  | { rule: "clip_volume"; follows: "show" | "typical"; gainDb: number }
  /** Given instead for a clip whose loudness is not measured; never raised. */
  | { rule: "unmeasured_clip_volume"; gainDb: number }
  | { rule: "sound"; layout: "stereo" | "5.1" };
