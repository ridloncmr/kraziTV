import { offsetAt } from "../calendar/local-time.js";
import {
  adTimeBefore,
  type AdRange,
  ADS_PER_HOUR_MS,
  airsOnlyAround,
  CLOCK_ADS_PER_HOUR_MS,
  LOOK_AHEAD_MS,
  MOST_BESIDE_MOVIE_MS,
  MOST_CATCH_UP_MS,
  MOVIE_FLEX,
  ON_TIME_MS,
} from "./ad-amounts.js";
import type {
  BreakSettings,
  ClockAlignment,
  UpcomingProgram,
} from "./contracts.js";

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
   * came. Their own lengths, without breaks, add up to at least the
   * look-ahead, so a missing next program means the search cannot see that
   * far, not that nothing follows. With a reservation near, only those that
   * would start before it.
   */
  programs: readonly UpcomingProgram[];
  /** When the next reservation starts, or null when none is ahead. */
  reservationStartsAt: number | null;
  /**
   * When the first program's breaks must have ended whatever follows, or null.
   * An infomercial's end by **To**, and may land there as on a half hour.
   */
  endsBy: number | null;
  /** Whether the channel has a commercial or filler to fill ad time with. */
  hasCommercialsOrFiller: boolean;
}

/**
 * Returns how many milliseconds of ads air between the first program's start
 * and the next one's, including what a movie next puts before itself. The
 * search looks ahead for a landing but keeps only this program's share, and
 * runs again before the next one, so nothing about a landing is ever stored
 * and chunked generation cannot change the answer.
 */
export function planAdTime(request: AdTimeRequest): number {
  const [first] = request.programs;
  if (first === undefined || !request.hasCommercialsOrFiller) return 0;
  const planned =
    request.reservationStartsAt === null
      ? planFreely(request, first)
      : planBeforeReservation(request, first, request.reservationStartsAt);
  return Math.round(Math.min(planned, roomBeforeEnd(request)));
}

/**
 * How long the catch-up block aims to be after a program that ends at
 * `programEndsAt`: until the next local half hour, up to its limit. Null when
 * the program ends on time and needs none.
 */
export function planCatchUp(
  programEndsAt: number,
  timeZone: string,
): number | null {
  return isOnHalfHour(programEndsAt, timeZone)
    ? null
    : Math.min(
        nextHalfHour(programEndsAt, timeZone) - programEndsAt,
        MOST_CATCH_UP_MS,
      );
}

/**
 * Whether a program starting at `startsAt` is on time: near enough to a local
 * half hour, on either side. Exported so a preview marks as on time exactly
 * what lining up counts as it.
 */
export function isOnHalfHour(startsAt: number, timeZone: string): boolean {
  const waitMs = nextHalfHour(startsAt, timeZone) - startsAt;
  return waitMs <= ON_TIME_MS || HALF_HOUR_MS - waitMs <= ON_TIME_MS;
}

/**
 * The most the first program's breaks may last without passing the time they
 * must end by, or pushing out a program that would air before the reservation;
 * null when neither limits them.
 * Clips are whole, so breaks can run past the ad time they aim for. Past the
 * look-ahead only the first program itself is certain to air.
 */
export function roomForBreaks(request: AdTimeRequest): number | null {
  const { startsAt, programs, reservationStartsAt } = request;
  const beforeEndMs = roomBeforeEnd(request);
  if (reservationStartsAt === null) {
    return beforeEndMs === Infinity ? null : beforeEndMs;
  }
  const room = reservationStartsAt - startsAt;
  const kept = isReservationNear(startsAt, reservationStartsAt)
    ? programsThatFit(programs, room)
    : programs.slice(0, 1);
  return Math.min(
    beforeEndMs,
    ...deadlinesFor(kept, startsAt, room).map(({ spareMs }) => spareMs),
  );
}

/** What the first program leaves before its breaks must end; Infinity when nothing says. */
function roomBeforeEnd({ startsAt, endsBy, programs }: AdTimeRequest): number {
  return endsBy === null
    ? Infinity
    : endsBy - startsAt - (programs[0]?.durationMs ?? 0);
}

/**
 * Whether a reservation is within the look-ahead, so every program that would
 * air before it without breaks must still air with them.
 */
export function isReservationNear(
  startsAt: number,
  reservationStartsAt: number | null,
): boolean {
  return (
    reservationStartsAt !== null &&
    reservationStartsAt - startsAt <= LOOK_AHEAD_MS
  );
}

/**
 * The first program's ad time with a reservation ahead. Inside the look-ahead
 * the reservation is the only landing, reached with every program that fits,
 * because airing one more show matters more than starting on a half hour. Past
 * the look-ahead it decides only when no other program comes before it.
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

  if (!isReservationNear(request.startsAt, reservationStartsAt)) {
    const spare = room - first.durationMs;
    // With no next program to see, one may still fit after this one unless
    // this one can end at the reservation itself.
    const isLast =
      fitting.length === 1 &&
      (programs.length > 1 ||
        spare <= entryRange(first, undefined, settings, true).most);
    if (!isLast) {
      return Math.min(
        planFreely({ ...request, programs: fitting }, first),
        spare,
      );
    }
  }
  const steps = climbingSteps(fitting, settings);
  return Math.min(
    ...deadlinesFor(fitting, request.startsAt, room).map(({ count, spareMs }) =>
      climbedShare(steps.slice(0, count), spareMs),
    ),
  );
}

/** What the breaks of the first `count` programs may last together. */
interface Deadline {
  count: number;
  spareMs: number;
}

/**
 * Every limit on the breaks of programs that all air within `room`: the last
 * must end by the reservation, and one that something else would soon replace
 * must start before then, or breaks would push it out.
 */
function deadlinesFor(
  programs: readonly UpcomingProgram[],
  startsAt: number,
  room: number,
): Deadline[] {
  const deadlines: Deadline[] = [];
  let length = 0;
  for (const [count, { durationMs, latestStartsAt }] of programs.entries()) {
    if (count > 0 && latestStartsAt !== undefined) {
      deadlines.push({ count, spareMs: latestStartsAt - startsAt - length });
    }
    length += durationMs;
  }
  return [...deadlines, { count: programs.length, spareMs: room - length }];
}

/** One program's ad time at each height programs climb to before a reservation. */
type Steps = readonly [number, number, number, number];

/**
 * The steps each program climbs from no ads to its limit. Movies leave their
 * own amount upward only at the last, once the shows are at their limit.
 */
function climbingSteps(
  programs: readonly UpcomingProgram[],
  settings: BreakSettings,
): Steps[] {
  return programs.map((program, index) => {
    const next = programs[index + 1];
    const own = entryRange(program, next, settings, false);
    const limit = entryRange(program, next, settings, true).most;
    return [own.least, own.preferred, own.most, limit];
  });
}

/**
 * The first program's share when these programs' ads must fit `spare`. All
 * climb the same steps together until it is used; what is left past the
 * limits is off air. Each later search stops at the same height, so the
 * programs still end on the deadline.
 */
function climbedShare(steps: readonly Steps[], spare: number): number {
  let share = 0;
  let total = 0;
  for (const step of [0, 1, 2, 3] as const) {
    const nextShare = steps[0]?.[step] ?? 0;
    const nextTotal = steps.reduce((sum, amounts) => sum + amounts[step], 0);
    if (spare < nextTotal) {
      const climbed = (spare - total) / (nextTotal - total);
      return share + (nextShare - share) * climbed;
    }
    share = nextShare;
    total = nextTotal;
  }
  return share;
}

/** The first program's ad time when no reservation decides it. */
function planFreely(request: AdTimeRequest, first: UpcomingProgram): number {
  return (
    findLanding(request, halfHoursAhead(request, first)) ??
    entryRange(first, request.programs[1], request.settings, false).preferred
  );
}

/**
 * Finds the landing the clock setting prefers among `halfHours`, in ascending
 * order, and returns the first program's share of its ad time, or null when
 * no allowed amount reaches one. Every show takes the soonest program end;
 * otherwise the share nearest the preferred one wins, and the sooner on a tie.
 */
function findLanding(
  { startsAt, settings, programs, endsBy }: AdTimeRequest,
  halfHours: readonly number[],
): number | null {
  const [first] = programs;
  if (first === undefined) return null;
  const clockAlignment = clockAlignmentOf(first, settings);
  if (clockAlignment === "never") return null;
  let best: { share: number; distance: number } | null = null;
  let length = 0;
  let before: AdRange = { least: 0, preferred: 0, most: 0 };
  let firstRange: AdRange | null = null;
  for (const [index, program] of programs.entries()) {
    length += program.durationMs;
    if (index > 0 && length > LOOK_AHEAD_MS + ON_TIME_MS) break;
    const next = programs[index + 1];
    const last = entryRange(program, next, settings, true);
    const total = addRanges(before, last);
    firstRange ??= last;
    for (const halfHour of halfHours) {
      const instant =
        index === 0 ? Math.min(halfHour, endsBy ?? Infinity) : halfHour;
      if (index > 0 && instant - startsAt > LOOK_AHEAD_MS) break;
      const needed = instant - startsAt - length;
      const reached = Math.min(Math.max(needed, total.least), total.most);
      if (Math.abs(needed - reached) > ON_TIME_MS) continue;
      const share = shareOf(firstRange, total, reached);
      if (clockAlignment === "every_show") return share;
      const distance = Math.abs(share - firstRange.preferred);
      if (best === null || distance < best.distance) best = { share, distance };
    }
    // A movie moves only to end on time itself. Programs after it absorb
    // the rest, so a later landing never changes a movie that airs now.
    if (index === 0 && program.isMovie) break;
    before = addRanges(before, entryRange(program, next, settings, false));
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
 * The ad time that may air between a program's start and the next one's. Of a
 * movie's own amount on `before_and_after_only`, only the half after it counts,
 * and the cap holds for that whole break. A movie next adds the half before it,
 * which is settled by its length alone.
 */
function entryRange(
  program: UpcomingProgram,
  next: UpcomingProgram | undefined,
  settings: BreakSettings,
  mayMoveMovie: boolean,
): AdRange {
  const own = adRange(program, settings, mayMoveMovie);
  const beforeNext = adTimeBefore(next, settings);
  const splits = airsOnlyAround(program, settings);
  const inEntry = (amount: number) =>
    splits
      ? Math.min(amount / 2 + beforeNext, MOST_BESIDE_MOVIE_MS)
      : amount + beforeNext;
  return {
    least: inEntry(own.least),
    preferred: inEntry(own.preferred),
    most: inEntry(own.most),
  };
}

/**
 * The ad time a dry run guesses a program takes, so the programs after it
 * start about when they will and the right rules choose them.
 */
export function guessAdTime(
  program: UpcomingProgram,
  settings: BreakSettings,
): number {
  return Math.round(adRange(program, settings, false).preferred);
}

/**
 * The ad time one program may take. A movie takes the owner's amount and
 * moves only to end on a landing itself, or to fill time before a reservation
 * that the shows cannot; on `never` nothing moves.
 */
function adRange(
  program: UpcomingProgram,
  settings: BreakSettings,
  mayMoveMovie: boolean,
): AdRange {
  const { durationMs, isMovie } = program;
  const hours = durationMs / HOUR_MS;
  const clockAlignment = clockAlignmentOf(program, settings);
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
    isMovie && mayMoveMovie && clockAlignment !== "never" ? MOVIE_FLEX : 0;
  return {
    least: preferred * (1 - flex),
    preferred,
    most: preferred * (1 + flex),
  };
}

/** How often one program tries to end on the half hour. */
function clockAlignmentOf(
  { isInfomercial }: UpcomingProgram,
  { clockAlignment }: BreakSettings,
): ClockAlignment {
  return isInfomercial === true && clockAlignment !== "never"
    ? "every_show"
    : clockAlignment;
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
 */
function halfHoursAhead(
  { startsAt, timeZone, settings, programs }: AdTimeRequest,
  first: UpcomingProgram,
): number[] {
  const longest =
    first.durationMs + entryRange(first, programs[1], settings, true).most;
  const until = startsAt + Math.max(LOOK_AHEAD_MS, longest + ON_TIME_MS);
  const instants: number[] = [];
  let instant = nextHalfHour(startsAt, timeZone);
  for (; instant <= until; instant += HALF_HOUR_MS) instants.push(instant);
  return instants;
}

/**
 * The first local half hour at or after an instant. Timezones change their
 * offset by whole half hours, so stepping on from it stays on the half hour
 * across a DST change.
 */
function nextHalfHour(instant: number, timeZone: string): number {
  const offset = offsetAt(instant, timeZone);
  return Math.ceil((instant + offset) / HALF_HOUR_MS) * HALF_HOUR_MS - offset;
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
