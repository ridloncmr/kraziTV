import { offsetAt } from "../calendar/local-time.js";
import {
  type AdRange,
  ADS_PER_HOUR_MS,
  CLOCK_ADS_PER_HOUR_MS,
  LOOK_AHEAD_MS,
  MOVIE_FLEX,
  ON_TIME_MS,
} from "./ad-amounts.js";
import type { BreakSettings, UpcomingProgram } from "./contracts.js";

const HOUR_MS = 60 * 60_000;
const HALF_HOUR_MS = HOUR_MS / 2;

/** Everything the ad time of one program is worked out from. */
export interface AdTimeRequest {
  /** When the first program starts. */
  startsAt: number;
  /** The programming timezone, whose half hours programs line up with. */
  timeZone: string;
  settings: BreakSettings;
  /**
   * The program to size, then those that would follow it if no reservation
   * came. They cover the look-ahead, so a missing next program means the
   * search cannot see that far, not that nothing follows.
   */
  programs: readonly UpcomingProgram[];
  /** When the next reservation starts, or null when none is ahead. */
  reservationStartsAt: number | null;
  /** Whether the channel has a commercial or filler to fill ad time with. */
  hasCommercialsOrFiller: boolean;
}

/**
 * Returns how many milliseconds of ads the first program gets. The search
 * looks ahead for a landing but keeps only this program's share, and runs
 * again before the next one, so nothing about a landing is ever stored and
 * chunked generation cannot change the answer.
 */
export function planAdTime(request: AdTimeRequest): number {
  const [first] = request.programs;
  if (first === undefined || !request.hasCommercialsOrFiller) return 0;
  return Math.round(
    request.reservationStartsAt === null
      ? planFreely(request, first)
      : planBeforeReservation(request, first, request.reservationStartsAt),
  );
}

/**
 * The first program's ad time with a reservation ahead: shrunk so every
 * program that fits still airs, else landing on the reservation, else grown
 * by the last program before it, whose shortfall is off air.
 */
function planBeforeReservation(
  request: AdTimeRequest,
  first: UpcomingProgram,
  reservationStartsAt: number,
): number {
  const { settings, programs } = request;
  const room = reservationStartsAt - request.startsAt;
  const fitting = programsThatFit(programs, room);
  if (fitting.length === 0) return 0;

  // Past the look-ahead, only this program is known to come first.
  const kept = room <= LOOK_AHEAD_MS ? fitting : [first];
  const spare =
    room - kept.reduce((sum, { durationMs }) => sum + durationMs, 0);
  const least = kept.map(
    (program, index) =>
      adRange(program, settings, index === kept.length - 1).least,
  );
  const leastTotal = least.reduce((sum, ms) => sum + ms, 0);
  if (spare < leastTotal) return (spare * (least[0] ?? 0)) / leastTotal;

  const before = { ...request, programs: fitting };
  const landing = findLanding(before, [reservationStartsAt]);
  if (landing !== null) return landing;
  const isLast = fitting.length === 1 && programs.length > 1;
  const wanted = isLast
    ? adRange(first, settings, true).most
    : planFreely(before, first);
  return Math.min(wanted, spare);
}

/** The first program's ad time when no reservation decides it. */
function planFreely(request: AdTimeRequest, first: UpcomingProgram): number {
  return (
    findLanding(request, halfHoursAhead(request, first)) ??
    adRange(first, request.settings, false).preferred
  );
}

/**
 * Finds the landing the clock setting prefers among `instants`, in ascending
 * order, and returns the first program's share of its ad time, or null when
 * no allowed amount reaches one. Every show takes the soonest program end;
 * otherwise the share nearest the preferred one wins, and the sooner on a tie.
 */
function findLanding(
  { startsAt, settings, programs }: AdTimeRequest,
  instants: readonly number[],
): number | null {
  if (settings.clockAlignment === "never") return null;
  let best: { share: number; distance: number } | null = null;
  let length = 0;
  let before: AdRange = { least: 0, preferred: 0, most: 0 };
  let firstRange: AdRange | null = null;
  for (const [index, program] of programs.entries()) {
    length += program.durationMs;
    if (index > 0 && length > LOOK_AHEAD_MS + ON_TIME_MS) break;
    const last = adRange(program, settings, true);
    const total = addRanges(before, last);
    firstRange ??= last;
    for (const instant of instants) {
      if (index > 0 && instant - startsAt > LOOK_AHEAD_MS) break;
      const needed = instant - startsAt - length;
      const reached = Math.min(Math.max(needed, total.least), total.most);
      if (Math.abs(needed - reached) > ON_TIME_MS) continue;
      const share = shareOf(firstRange, total, reached);
      if (settings.clockAlignment === "every_show") return share;
      const distance = Math.abs(share - firstRange.preferred);
      if (best === null || distance < best.distance) best = { share, distance };
    }
    // A movie moves only to end on time itself. Programs after it absorb
    // the rest, so a later landing never changes a movie that airs now.
    if (index === 0 && program.isMovie) break;
    before = addRanges(before, adRange(program, settings, false));
  }
  return best?.share ?? null;
}

/**
 * One program's part of a landing's ad time. Every program moves the same
 * fraction of the way from its preferred amount to its limit, which for
 * shows is the same as sharing in proportion to length.
 */
function shareOf(range: AdRange, total: AdRange, reached: number): number {
  const limit = reached < total.preferred ? "least" : "most";
  const width = total[limit] - total.preferred;
  const moved = width === 0 ? 0 : (reached - total.preferred) / width;
  return range.preferred + (range[limit] - range.preferred) * moved;
}

/**
 * The ad time one program may take. A movie takes the owner's amount and
 * moves only when the landing is its own end; on `never` nothing moves.
 */
function adRange(
  { durationMs, isMovie }: UpcomingProgram,
  settings: BreakSettings,
  endsAtLanding: boolean,
): AdRange {
  const hours = durationMs / HOUR_MS;
  const { clockAlignment } = settings;
  if (!isMovie && clockAlignment !== "never") {
    const { least, preferred, most } = CLOCK_ADS_PER_HOUR_MS[clockAlignment];
    return {
      least: least * hours,
      preferred: preferred * hours,
      most: most * hours,
    };
  }
  const amount = isMovie ? settings.adsInMovies : settings.adsInShows;
  const preferred = ADS_PER_HOUR_MS[amount] * hours;
  const flex =
    isMovie && endsAtLanding && clockAlignment !== "never" ? MOVIE_FLEX : 0;
  return {
    least: preferred * (1 - flex),
    preferred,
    most: preferred * (1 + flex),
  };
}

/** Adds two programs' ranges, for the ad time they may take together. */
function addRanges(a: AdRange, b: AdRange): AdRange {
  return {
    least: a.least + b.least,
    preferred: a.preferred + b.preferred,
    most: a.most + b.most,
  };
}

/**
 * The local half hours a landing could be on, soonest first. They run to the
 * end of the look-ahead, or to where the first program could end if later.
 * Timezones change their offset by whole half hours, so the offset at the
 * start holds across a DST change.
 */
function halfHoursAhead(
  { startsAt, timeZone, settings }: AdTimeRequest,
  first: UpcomingProgram,
): number[] {
  const offset = offsetAt(startsAt, timeZone);
  const longest = first.durationMs + adRange(first, settings, true).most;
  const until = startsAt + Math.max(LOOK_AHEAD_MS, longest + ON_TIME_MS);
  const instants: number[] = [];
  let instant =
    Math.ceil((startsAt + offset) / HALF_HOUR_MS) * HALF_HOUR_MS - offset;
  for (; instant <= until; instant += HALF_HOUR_MS) instants.push(instant);
  return instants;
}

/** The leading programs that end within `room` when none has a break. */
function programsThatFit(
  programs: readonly UpcomingProgram[],
  room: number,
): readonly UpcomingProgram[] {
  let length = 0;
  const misfit = programs.findIndex(
    (program) => (length += program.durationMs) > room,
  );
  return misfit === -1 ? programs : programs.slice(0, misfit);
}
