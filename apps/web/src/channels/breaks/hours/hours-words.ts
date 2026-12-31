import type { TimeWindow } from "../../../controls/time-window/time-window.js";
import type {
  ChannelBucket,
  ListedBucketMember,
} from "../../../http/contracts/channel-buckets.js";
import type { ProgrammingRule } from "../../../http/contracts/programming.js";
import { bucketNameInText } from "../breaks-words.js";

const DAY_MINUTES = 24 * 60;

/** The hours most people would call the day; a bucket silent through all of them has none "during the day". */
const DAYTIME: TimeWindow = { startMinute: 8 * 60, endMinute: 18 * 60 };

// Fixed locale, as the sentence around the list is English.
const LIST = new Intl.ListFormat("en-US");
const EITHER = new Intl.ListFormat("en-US", { type: "disjunction" });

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
  const airsInDaytime =
    isWithinAny(windows, DAYTIME.startMinute) ||
    windows.some(({ startMinute }) => isWithinAny([DAYTIME], startMinute));
  const be = bucket === "filler" ? "is" : "are";
  const when = airsInDaytime ? "the rest of the time" : "during the day";
  return `Everything here airs only ${LIST.format(covered.map(rangeWords))}, so there ${be} no ${bucketNameInText(bucket)} ${when}.`;
}

/**
 * Says when infomercials air, or would. It says only that they can, because a
 * program's length, its hours, or a Special may still keep them off. When the
 * hours leave nothing for the whole window, the channel's shows play instead.
 */
export function infomercialWindowWords(
  { givesWindow, members }: ChannelBucket,
  window: TimeWindow,
): string {
  const range = rangeWords(window);
  if (!givesWindow) {
    return `Infomercials will air every day ${range} once something that fits is in here.`;
  }
  const [first] = uncoveredStretches(members, window);
  if (
    first?.startMinute === window.startMinute &&
    first.endMinute === window.endMinute
  ) {
    return `This channel's shows go on as usual ${range}. To air infomercials then, change the hours set above, or From and To.`;
  }
  return `Infomercials can air every day ${range}, in place of this channel's shows. The show on at ${timeOfDay(window.startMinute)} finishes first.`;
}

/** Names the part of the infomercial window that the hours in its bucket leave out, if any. */
export function uncoveredWindowWords(
  { members }: ChannelBucket,
  window: TimeWindow,
): string | undefined {
  const uncovered = uncoveredStretches(members, window);
  return uncovered.length === 0
    ? undefined
    : `Nothing here can air ${EITHER.format(uncovered.map(rangeWords))}.`;
}

/**
 * Names the hours a rule loses to infomercials, or nothing when it loses none.
 * Only hours when something here can air count, since the rule goes on through
 * the rest. A rule without shows has none to lose. Its days and dates are left
 * out, as the window is the same every day.
 */
export function replacedRuleWords(
  { name, sources, window: ruleHours }: ProgrammingRule,
  { givesWindow, members }: ChannelBucket,
  window: TimeWindow,
): string | undefined {
  if (!givesWindow || sources.length === 0) return undefined;
  const uncovered = uncoveredStretches(members, window);
  const lost = stretchesOf(
    (minute) =>
      isWithinAny([window], minute) &&
      !isWithinAny(uncovered, minute) &&
      (ruleHours === null || isWithinAny([ruleHours], minute)),
    window.startMinute,
  );
  return lost.length === 0
    ? undefined
    : `This replaces your ${name} rule ${LIST.format(lost.map(rangeWords))}.`;
}

/**
 * Lists the stretches of the infomercial window that no member's hours reach,
 * from its start on. Only members with something that fits it count, and
 * without any there are no hours to speak of.
 */
function uncoveredStretches(
  members: readonly ListedBucketMember[],
  window: TimeWindow,
): TimeWindow[] {
  const windows: TimeWindow[] = [];
  for (const { clipCount, tooLongForWindowCount = 0, hours } of members) {
    if (clipCount === tooLongForWindowCount) continue;
    if (hours === null) return [];
    windows.push(hours);
  }
  if (windows.length === 0) return [];
  return stretchesOf(
    (minute) => isWithinAny([window], minute) && !isWithinAny(windows, minute),
    window.startMinute,
  );
}

/** What two time fields mean past midnight, and whose clock they follow once that is known. */
export function hoursHint(programmingTimezone: string | undefined): string {
  const past = "Hours that end before they start run past midnight.";
  return programmingTimezone === undefined
    ? past
    : `${past} Times follow the server's programming timezone, ${programmingTimezone}, not this browser's.`;
}

/**
 * Joins windows that touch or overlap, midnight included. Together covering
 * the whole day leaves none, as there is then no edge to name.
 */
function mergeWindows(windows: readonly TimeWindow[]): TimeWindow[] {
  return stretchesOf((minute) => isWithinAny(windows, minute));
}

/**
 * Lists the longest stretches of the day whose every minute `isIn`, in order
 * from the minute `from`. One may run past midnight; the whole day gives none.
 */
function stretchesOf(
  isIn: (minute: number) => boolean,
  from = 0,
): TimeWindow[] {
  const stretches: TimeWindow[] = [];
  for (let passed = 0; passed < DAY_MINUTES; passed++) {
    const start = (from + passed) % DAY_MINUTES;
    const before = (start + DAY_MINUTES - 1) % DAY_MINUTES;
    if (!isIn(start) || isIn(before)) continue;
    let end = start;
    while (isIn(end)) end = (end + 1) % DAY_MINUTES;
    stretches.push({ startMinute: start, endMinute: end });
  }
  return stretches;
}

/** Whether a minute of the day is in any window, one that runs past midnight included. */
function isWithinAny(windows: readonly TimeWindow[], minute: number): boolean {
  return windows.some(({ startMinute, endMinute }) =>
    startMinute < endMinute
      ? minute >= startMinute && minute < endMinute
      : minute >= startMinute || minute < endMinute,
  );
}

/** Says when a stretch begins and ends inside a sentence: `from 10 PM to 4 AM`. */
function rangeWords({ startMinute, endMinute }: TimeWindow): string {
  return `from ${timeOfDay(startMinute)} to ${timeOfDay(endMinute)}`;
}

/** A minute of the day in 12-hour form, naming the minutes only when there are some: `10 PM`, `10:30 PM`. */
function timeOfDay(minute: number): string {
  const hour = Math.floor(minute / 60);
  const past = minute % 60;
  const minutes = past === 0 ? "" : `:${String(past).padStart(2, "0")}`;
  return `${hour % 12 || 12}${minutes} ${hour < 12 ? "AM" : "PM"}`;
}
