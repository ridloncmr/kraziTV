import type { TimeWindow } from "../../../controls/time-window/time-window.js";
import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import { bucketNameInText } from "../breaks-words.js";

const DAY_MINUTES = 24 * 60;

/** The hours most people would call the day; a bucket silent through all of them has none "during the day". */
const DAYTIME: TimeWindow = { startMinute: 8 * 60, endMinute: 18 * 60 };

// Fixed locale, as the sentence around the list is English.
const LIST = new Intl.ListFormat("en-US");

/** Says when a member may air, such as `10 PM–4 AM`. */
export function hoursWords({ startMinute, endMinute }: TimeWindow): string {
  return `${timeOfDay(startMinute)}–${timeOfDay(endMinute)}`;
}

/**
 * Says that a bucket has nothing for part of the day, and when it does, or
 * nothing when its hours leave no part out. Only members that give a clip
 * count, since the others air at no hour.
 */
export function uncoveredHoursWords({
  bucket,
  members,
}: ChannelBucket): string | undefined {
  const windows: TimeWindow[] = [];
  for (const { clipCount, hours } of members) {
    if (clipCount === 0) continue;
    if (hours === null) return undefined;
    windows.push(hours);
  }
  const covered = mergeWindows(windows);
  if (covered.length === 0) return undefined;
  const ranges = covered.map(
    ({ startMinute, endMinute }) =>
      `from ${timeOfDay(startMinute)} to ${timeOfDay(endMinute)}`,
  );
  const airsInDaytime =
    isWithinAny(windows, DAYTIME.startMinute) ||
    windows.some(({ startMinute }) => isWithinAny([DAYTIME], startMinute));
  const be = bucket === "filler" ? "is" : "are";
  const when = airsInDaytime ? "the rest of the time" : "during the day";
  return `Everything here airs only ${LIST.format(ranges)}, so there ${be} no ${bucketNameInText(bucket)} ${when}.`;
}

/**
 * Joins windows that touch or overlap, midnight included. Together covering
 * the whole day leaves none, as there is then no edge to name.
 */
function mergeWindows(windows: readonly TimeWindow[]): TimeWindow[] {
  const merged: TimeWindow[] = [];
  for (let start = 0; start < DAY_MINUTES; start++) {
    const before = (start + DAY_MINUTES - 1) % DAY_MINUTES;
    if (!isWithinAny(windows, start) || isWithinAny(windows, before)) continue;
    let end = start;
    while (isWithinAny(windows, end)) end = (end + 1) % DAY_MINUTES;
    merged.push({ startMinute: start, endMinute: end });
  }
  return merged;
}

/** Whether a minute of the day is in any window, one that runs past midnight included. */
function isWithinAny(windows: readonly TimeWindow[], minute: number): boolean {
  return windows.some(({ startMinute, endMinute }) =>
    startMinute < endMinute
      ? minute >= startMinute && minute < endMinute
      : minute >= startMinute || minute < endMinute,
  );
}

/** A minute of the day in 12-hour form, naming the minutes only when there are some: `10 PM`, `10:30 PM`. */
function timeOfDay(minute: number): string {
  const hour = Math.floor(minute / 60);
  const past = minute % 60;
  const minutes = past === 0 ? "" : `:${String(past).padStart(2, "0")}`;
  return `${hour % 12 || 12}${minutes} ${hour < 12 ? "AM" : "PM"}`;
}
