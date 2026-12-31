import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import type { PreviewProgram } from "../../../http/contracts/programming.js";

const DAY_MS = 24 * 60 * 60_000;

/**
 * Estimates how many times a day each ad in Commercials would air: a day's ad
 * time at the previewed programs' rate, over how long all the ads run once.
 * Nothing when the preview airs no ads, or when ads kept to certain hours are
 * judged from less than a day, which may miss those hours or hold little else.
 */
export function estimateAiringsPerDay(
  programs: readonly PreviewProgram[],
  { totalDurationMs, members }: ChannelBucket,
): number | undefined {
  const first = programs[0];
  const last = programs.at(-1);
  if (!first || !last || totalDurationMs === 0) return undefined;
  const previewedMs = Date.parse(last.endsAt) - Date.parse(first.startsAt);
  if (members.some(({ hours }) => hours !== null) && previewedMs < DAY_MS) {
    return undefined;
  }
  const adMs = programs
    .flatMap(({ breaks }) => breaks)
    .reduce((total, { commercialMs }) => total + commercialMs, 0);
  if (adMs === 0) return undefined;
  return ((adMs / previewedMs) * DAY_MS) / totalDurationMs;
}
