import type { PackagingPlan } from "../krazi-morph/contracts.js";

/**
 * The plan every item aired on before kraziMorph: 1080p at 30 fps, x264's own
 * defaults, no deinterlacing, stereo. Tests state only what they depend on.
 */
export function packagingPlan(
  overrides: Partial<PackagingPlan> = {},
): PackagingPlan {
  return {
    canvas: { width: 1920, height: 1080 },
    frameRate: { num: 30, den: 1 },
    crop: null,
    deinterlace: false,
    video: { encoder: "libx264", preset: "medium", crf: 23 },
    audio: { codec: "aac", channels: 2, bitrate: "128k" },
    gainDb: 0,
    reasons: [],
    ...overrides,
  };
}
