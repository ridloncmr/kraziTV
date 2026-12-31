import type { GeneratedClip } from "../generated-clips/contracts.js";

/** A five-second bumper over a plain color, with no music or logo. */
export const generatedClip = (
  overrides: Partial<GeneratedClip> = {},
): GeneratedClip => ({
  background: { kind: "color", color: "#203040" },
  musicFile: null,
  logoFile: null,
  name: "Comedy",
  lines: ["We'll be right back"],
  lengthMs: 5_000,
  ...overrides,
});
