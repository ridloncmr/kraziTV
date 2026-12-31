import type { SoftwareReason } from "../video-encoder/contracts.js";

/**
 * How one channel's broadcast looks, chosen by its owner. A signal session
 * keeps the profile it started with until it stops.
 */
export type BroadcastProfile = {
  /**
   * `auto` airs each item at its own size, up to `ceiling`; `fixed` airs
   * every item on one 16:9 canvas of that height.
   */
  sizeMode: "auto" | "fixed";
  /**
   * The largest frame height aired. The heights above 1080 need a hardware
   * encoder (broadcast profiles spec 0004).
   */
  ceiling: 480 | 720 | 1080 | 1440 | 2160;
  quality: "better" | "normal" | "smaller";
  effort: "low" | "medium" | "high" | "highest";
  deinterlace: "when_needed" | "never" | "always";
  /** Whether a 4:3 item keeps its shape under `auto` or gets bars drawn in. */
  narrowAspect: "native" | "pillarbox";
  /** `surround` airs every item in 5.1, one with stereo sound included. */
  sound: "stereo" | "surround";
};

/** The profile of a channel whose owner has saved none. */
export const DEFAULT_BROADCAST_PROFILE: Readonly<BroadcastProfile> =
  Object.freeze({
    sizeMode: "auto",
    ceiling: 1080,
    quality: "normal",
    effort: "medium",
    deinterlace: "when_needed",
    narrowAspect: "native",
    sound: "stereo",
  });

/**
 * A channel's logo and how its owner wants it drawn in a corner of the picture.
 * It travels with an item and not with the profile, which a session keeps, so a
 * change shows from a later item without a restart.
 */
export type StationBug = {
  /** The logo, always a PNG. Kept out of the plan, which logs and screens show. */
  logoPath: string;
  corner: "top_left" | "top_right" | "bottom_left" | "bottom_right";
  size: "small" | "medium" | "large";
  /** How solid it is, from 0.25 to 1. */
  opacity: number;
};

/** A station bug in pixels of its item's canvas; every length is even. */
export type PlannedBug = Pick<StationBug, "corner" | "opacity"> & {
  /**
   * The most room the logo gets. It keeps its shape inside, so it may be
   * narrower or shorter, and then still sits against its corner.
   */
  box: { width: number; height: number };
  /** How far the logo is from both edges of its corner. */
  margin: number;
  /** What to convert the logo's color with, so it matches the picture's. */
  colorMatrix: "bt709" | "smpte170m";
};

/**
 * One encoder and the settings that are its own. `crf`, `qp`, and `cq` all
 * say how much quality to keep, each on its encoder's scale.
 */
export type VideoEncoding =
  | { encoder: "libx264"; preset: string; crf: number }
  | { encoder: "h264_vaapi"; device: string; qp: number }
  | { encoder: "h264_nvenc"; preset: string; cq: number };

/**
 * How one playout item is encoded. The argument builder expresses a plan and
 * decides nothing itself.
 */
export type PackagingPlan = {
  /** The frame aired, in square pixels; both sides are even. */
  canvas: { width: number; height: number };
  /**
   * Frames per second as a ratio, so 24000/1001 stays exact. The GOP is one
   * second at this rate, which the join backlog counts on (ADR 0018).
   */
  frameRate: { num: number; den: number };
  /**
   * The centered part of the stored frame that is picture, in stored pixels
   * with even sides, when the owner says the file has bars baked in.
   */
  crop: { width: number; height: number } | null;
  deinterlace: boolean;
  /** Drawn over the finished picture; absent when the item carries none. */
  stationBug?: PlannedBug;
  video: VideoEncoding;
  /** The same for every item of a session, so the splice never changes it. */
  audio: { codec: "aac"; channels: 2 | 6; bitrate: "128k" | "384k" };
  /**
   * How far the item's sound is raised, or lowered when negative; 0 leaves it
   * alone. Peaks near full scale are raised less, or not at all.
   */
  gainDb: number;
  /** Every rule that shaped the plan, in the order applied. */
  reasons: PlanReason[];
};

/** One rule kraziMorph applied to an item, and what it applied it to. */
export type PlanReason =
  /** An owner's source hint; `progressive` only when it stops a deinterlace. */
  | { rule: "hint"; hint: "play_safe" | "shape" | "progressive" }
  /**
   * `from` is the stored frame; `to` is its display size, after any crop and
   * before any limit.
   */
  | { rule: "native_canvas"; from: string; to: string }
  /** `fps` is the rate aired, after any halving. */
  | { rule: "native_frame_rate"; fps: string }
  | { rule: "default_frame_rate"; because: "fixed" | "unknown" | "too_low" }
  | { rule: "ceiling"; ceiling: number }
  /** The owner's ceiling is above what the encoder can keep up with now. */
  | { rule: "ceiling_unavailable"; saved: number }
  | { rule: "fixed_canvas" }
  | { rule: "pillarbox" }
  | { rule: "unknown_facts"; fallback: "default_canvas" }
  | { rule: "no_video" }
  | { rule: "previous_item" }
  /**
   * A clip took its canvas and frame rate from the show its break is in, planned
   * again for the encoder of now. With a ceiling above 1080, one that changed
   * since the show started gives another size of the same shape.
   */
  | { rule: "show_canvas" }
  | { rule: "deinterlace"; because: "header" | "detected" | "hint" | "always" }
  /** The item carries the channel's logo, drawn in its corner. */
  | { rule: "station_bug" }
  /** Why a program got its encoder. A card has none: it is always software. */
  | {
      rule: "encoder";
      name: VideoEncoding["encoder"];
      because: "hardware" | SoftwareReason;
    }
  /** The setting is named as its encoder names it. */
  | ({ rule: "quality" } & ({ crf: number } | { qp: number } | { cq: number }))
  | { rule: "effort"; preset: string }
  | { rule: "startup"; preset: "veryfast" }
  /**
   * A clip was matched to the show around it, or to a typical loudness when it
   * airs between shows or its show is not measured. 0 when that changes nothing.
   */
  | { rule: "clip_volume"; follows: "show" | "typical"; gainDb: number }
  /**
   * How loud a clip is was never measured, so it is never raised: 0, or lowered
   * in a show quieter than typical.
   */
  | { rule: "unmeasured_clip_volume"; gainDb: number }
  | { rule: "sound"; layout: "stereo" | "5.1" };

/** One rule's answer, with the reasons it adds to the plan. */
export type Decision<Value> = { value: Value; reasons: PlanReason[] };
