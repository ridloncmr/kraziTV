import type { BroadcastProfile } from "../../http/contracts/channels.js";

/** One option of a broadcast setting, with the words the owner picks it by. */
export type BroadcastChoice<Value> = { value: Value; label: string };

/**
 * Every choice of each broadcast setting the tab shows, default first
 * (broadcast profiles spec 0002), except the sizes, which run from largest to
 * smallest and are not all offered: see `offeredSizes`. The tab does not offer
 * `sound`, which a save sends back as it was read.
 */
export const BROADCAST_CHOICES: {
  [
    Setting in Exclude<keyof BroadcastProfile, "sound">
  ]: readonly BroadcastChoice<BroadcastProfile[Setting]>[];
} = {
  sizeMode: [
    { value: "auto", label: "Match each show, up to" },
    { value: "fixed", label: "Always" },
  ],
  ceiling: [
    { value: 2160, label: "4K" },
    { value: 1440, label: "1440p" },
    { value: 1080, label: "1080p" },
    { value: 720, label: "720p" },
    { value: 480, label: "480p" },
  ],
  quality: [
    { value: "normal", label: "Normal" },
    { value: "better", label: "Sharper, uses more bandwidth" },
    { value: "smaller", label: "Lighter, smaller and a little softer" },
  ],
  effort: [
    { value: "medium", label: "Medium" },
    { value: "low", label: "Low, easiest on your computer" },
    { value: "high", label: "High" },
    { value: "highest", label: "Highest, needs a very fast processor" },
  ],
  deinterlace: [
    { value: "when_needed", label: "Fix combing when found" },
    { value: "never", label: "Leave as is" },
    { value: "always", label: "Always fix" },
  ],
  narrowAspect: [
    { value: "native", label: "Keep their shape" },
    { value: "pillarbox", label: "Fit a widescreen picture" },
  ],
};

/**
 * The sizes to offer when the encoder keeps up with `maxCeiling`, plus any in
 * `kept`: a channel's saved size stays listed while it is unavailable, so
 * the tab never shows a size the channel does not have.
 */
export function offeredSizes(
  maxCeiling: BroadcastProfile["ceiling"],
  kept: readonly BroadcastProfile["ceiling"][],
): readonly BroadcastChoice<BroadcastProfile["ceiling"]>[] {
  return BROADCAST_CHOICES.ceiling.filter(
    ({ value }) => value <= maxCeiling || kept.includes(value),
  );
}
