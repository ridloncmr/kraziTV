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
