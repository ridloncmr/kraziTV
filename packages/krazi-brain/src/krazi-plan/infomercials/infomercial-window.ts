import {
  appliesAt,
  nextApplicabilityChange,
} from "../../calendar/applicability.js";
import type {
  CalendarConditions,
  TimeWindow,
} from "../../calendar/contracts.js";
import { offsetAt } from "../../calendar/local-time.js";

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
const DAY_MS = DAY_MINUTES * MINUTE_MS;

/**
 * How far before an instant the search for its night begins. A night lasts
 * under two days even when clocks going forward skip the only minutes the
 * window is closed, so an earlier start always sees this one open.
 */
const SEARCH_BACK_MS = 3 * DAY_MS;

/** One night of the infomercial window, half-open, as UTC instants. */
interface InfomercialNight {
  opensAt: number;
  closesAt: number;
}

/**
 * Whether a program is no longer than an ordinary night from **From** to
 * **To**. A longer one is never used, not even on the night clocks go back, so
 * the owner can be told of it whatever the date.
 */
export function fitsInfomercialWindow(
  durationMs: number,
  { startMinute, endMinute }: TimeWindow,
): boolean {
  const minutes = (endMinute - startMinute + DAY_MINUTES) % DAY_MINUTES;
  return durationMs <= minutes * MINUTE_MS;
}

/**
 * Whether the infomercial window is open at a UTC instant (breaks and
 * branding spec 0005). It asks for the night rather than the local time
 * alone, because a repeated hour stays inside a window that opened in it.
 */
export function isInfomercialWindowOpen(
  window: TimeWindow,
  instant: number,
  timeZone: string,
): boolean {
  return findInfomercialNight(window, instant, timeZone) !== null;
}

/**
 * Returns the night an instant falls in, or null while the window is closed.
 * The window recurs every day in the programming timezone. A **From** that
 * clocks going forward skip opens at the first instant after it. When clocks
 * go back over **From** or **To**, the window stays open from the first
 * **From** to the last **To**, so the night closes once. The accepted exception
 * is a window open more than 22 hours a day: when its closed part falls wholly
 * inside the repeated time, it closes both times.
 */
export function findInfomercialNight(
  window: TimeWindow,
  instant: number,
  timeZone: string,
): InfomercialNight | null {
  if (window.startMinute === window.endMinute) {
    throw new Error("a window must not start and end at the same minute");
  }
  const conditions: CalendarConditions = {
    dates: { kind: "any" },
    weekdays: null,
    window,
  };
  // Generation asks before every program, so answer most of the day cheaply:
  // hours outside From to To are in a night only near clocks going back.
  if (
    !appliesAt(conditions, instant, timeZone) &&
    offsetAt(instant - DAY_MS, timeZone) <= offsetAt(instant + DAY_MS, timeZone)
  ) {
    return null;
  }
  const flipAfter = (from: number) => nextFlip(conditions, from, timeZone);

  let opensAt = instant - SEARCH_BACK_MS;
  if (appliesAt(conditions, opensAt, timeZone)) opensAt = flipAfter(opensAt);
  opensAt = flipAfter(opensAt);
  while (opensAt <= instant) {
    let closesAt = flipAfter(opensAt);
    let reopensAt = flipAfter(closesAt);
    // Closed for less time than the clock went back: only the repeated hour
    // reads as outside the window, so the night has not ended.
    const wentBack =
      offsetAt(closesAt - 1, timeZone) - offsetAt(reopensAt, timeZone);
    if (reopensAt - closesAt < wentBack) {
      closesAt = flipAfter(reopensAt);
      reopensAt = flipAfter(closesAt);
    }
    if (instant < closesAt) return { opensAt, closesAt };
    opensAt = reopensAt;
  }
  return null;
}

/**
 * The first instant after `from` where the conditions stop or start
 * applying. `nextApplicabilityChange` also stops where nothing flips, such
 * as local midnight, so those stops are stepped over.
 */
function nextFlip(
  conditions: CalendarConditions,
  from: number,
  timeZone: string,
): number {
  const applied = appliesAt(conditions, from, timeZone);
  let at = from;
  do at = nextApplicabilityChange(conditions, at, timeZone);
  while (appliesAt(conditions, at, timeZone) === applied);
  return at;
}
