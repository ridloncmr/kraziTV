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
  });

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
  video: { encoder: "libx264"; preset: string; crf: number };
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
  | { rule: "fixed_canvas" }
  | { rule: "pillarbox" }
  | { rule: "unknown_facts"; fallback: "default_canvas" }
  | { rule: "no_video" }
  | { rule: "previous_item" }
  | { rule: "deinterlace"; because: "header" | "detected" | "hint" | "always" }
  | { rule: "quality"; crf: number }
  | { rule: "effort"; preset: string }
  | { rule: "startup"; preset: "veryfast" };
