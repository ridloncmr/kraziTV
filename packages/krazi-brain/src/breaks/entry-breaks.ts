import type { GeneratedScheduleEntry } from "../schedule/contracts.js";
import { fitsBefore } from "../schedule/schedule-policy.js";
import {
  adTimeBefore,
  MOST_BESIDE_MOVIE_MS,
  MOST_CATCH_UP_MS,
  ON_TIME_MS,
} from "./ad-amounts.js";
import {
  type AdTimeRequest,
  planAdTime,
  planCatchUp,
  roomForBreaks,
} from "./ad-time.js";
import { placeBreaks } from "./break-placement.js";
import {
  breakLength,
  CLIPS_START,
  fillBreak,
  type FillBreakRequest,
  hasCommercialsOrFiller,
} from "./clips/fill-break.js";
import type {
  BreakInputs,
  ChannelBuckets,
  FilledBreak,
  PlannedBreak,
  UpcomingProgram,
} from "./contracts.js";

/** Everything one entry's breaks are decided from. */
interface EntryBreaksRequest {
  /** The entry timed by its media alone. */
  entry: GeneratedScheduleEntry;
  /** The entry before it in this run, or undefined when it is the first. */
  previous: GeneratedScheduleEntry | undefined;
  /**
   * The programs that would follow if no reservation came, until their own
   * lengths and this one's pass the look-ahead. With a reservation near, only
   * those that would start before it without breaks.
   */
  ahead: readonly UpcomingProgram[];
  /** When the next reservation starts, or null when none is ahead. */
  reservationStartsAt: number | null;
  /** A program inside a reservation gets no breaks. */
  isInReservation: boolean;
  /** The night of the infomercial window in effect at an instant, or null. */
  nightAt: (instant: number) => { opensAt: number; closesAt: number } | null;
  /** Whether the window has an infomercial it could start at an instant. */
  hasInfomercialAt: (instant: number) => boolean;
  channelSeed: number;
  timeZone: string;
  inputs: BreakInputs;
}

/**
 * Returns an entry with its breaks: how much ad time it gets, where that goes,
 * and the clips that fill it. Its end moves out by exactly what the clips last.
 * Every entry carries the clip progress as it leaves it, breaks or none, so
 * regeneration can resume after any of them. A program the infomercial window
 * airs plays whole, and the show airing when it opens is followed by the
 * catch-up block when an infomercial can start after it (breaks and branding
 * spec 0005).
 */
export function addBreaks(request: EntryBreaksRequest): GeneratedScheduleEntry {
  const { entry, previous, ahead, inputs } = request;
  const { settings, buckets } = inputs;
  const program = toProgram(entry, inputs);
  const adTime: AdTimeRequest = {
    startsAt: entry.startsAt,
    timeZone: request.timeZone,
    settings,
    programs: [program, ...ahead],
    reservationStartsAt: request.reservationStartsAt,
    endsBy:
      program.isInfomercial === true
        ? (request.nightAt(entry.startsAt)?.closesAt ?? null)
        : null,
    hasCommercialsOrFiller: hasCommercialsOrFiller(buckets),
  };
  const next = nextProgram(adTime);
  const totalMs = request.isInReservation ? 0 : planAdTime(adTime);
  const nextMovieShareMs = Math.min(
    totalMs,
    Math.round(adTimeBefore(next, settings)),
  );
  const planned = placeBreaks({
    program,
    adTimeMs: totalMs - nextMovieShareMs,
    breakPoints:
      program.isInfomercial === true
        ? []
        : (inputs.breakPoints.get(entry.mediaItemId) ?? []),
    settings,
    nextMovieShareMs,
    isInReservation: request.isInReservation,
    hasCommercials: buckets.commercials.length > 0,
    hasPromoBumperOrStationId:
      buckets.promos.length +
        buckets.bumpers.length +
        buckets.stationIds.length >
        0 || inputs.generatedPromos !== undefined,
  });

  const roomMs = roomForBreaks(adTime);
  const breaks: FilledBreak[] = [];
  let progress =
    previous === undefined
      ? inputs.progress
      : (previous.clipProgress ?? CLIPS_START);
  let breaksMs = 0;
  let missedMs = 0;
  for (const place of request.isInReservation ? [] : withBreakAfter(planned)) {
    const startsAt =
      entry.startsAt + (place.offsetMs ?? entry.durationMs) + breaksMs;
    const leftMs = roomMs === null ? null : roomMs - breaksMs;
    const catchUpMs =
      place.offsetMs === null && mayCatchUp(request, adTime, startsAt)
        ? planCatchUp(startsAt, request.timeZone)
        : null;
    const plan =
      place.offsetMs === null
        ? withMissed(place, missedMs, nextMovieShareMs > 0)
        : place;
    const ordinary: FillBreakRequest = {
      planned: plan,
      startsAt,
      timeZone: request.timeZone,
      channelSeed: request.channelSeed,
      programSeriesKey: inputs.seriesKeys?.get(entry.mediaItemId) ?? null,
      programShowKey: inputs.showKeys?.get(entry.mediaItemId) ?? null,
      buckets,
      generatedPromos: inputs.generatedPromos ?? null,
      progress,
      longestBreakMinutes: settings.longestBreakMinutes,
      hardLimitMs: leftMs,
      mayRepeatClips: false,
      previousProgramEndsAt:
        previous === undefined
          ? inputs.previousProgramEndsAt
          : programEndsAt(previous),
      nextProgramMs: next?.durationMs ?? null,
    };
    const catchUp =
      catchUpMs === null
        ? null
        : fillCatchUp(ordinary, catchUpMs, request.hasInfomercialAt);
    const result = catchUp ?? fillBreak(ordinary);
    progress = result.progress;
    missedMs += plan.targetMs - breakLength(result.filled);
    if (result.filled.clips.length === 0) continue;
    breaks.push(result.filled);
    breaksMs += breakLength(result.filled);
  }
  return {
    ...entry,
    endsAt: entry.startsAt + entry.durationMs + breaksMs,
    ...(breaks.length > 0 ? { breaks } : {}),
    // A break names every clip it airs but a held spot, which moves no shuffle,
    // so none named means no progress yet.
    ...(progress.lastBreakMediaItemIds.length > 0
      ? { clipProgress: progress }
      : {}),
  };
}

/**
 * Fills the catch-up block in place of an ordinary break, or returns null where
 * no infomercial could start after it, since starting one on the half hour is
 * all it is for. Clips that end seconds before an infomercial's hours open would
 * miss it, so the block then runs on for as long as it is still on time. A long
 * clip that would end it late is no help, however near it comes, because shorter
 * ones can repeat.
 */
function fillCatchUp(
  ordinary: FillBreakRequest,
  catchUpMs: number,
  hasInfomercialAt: EntryBreaksRequest["hasInfomercialAt"],
): ReturnType<typeof fillBreak> | null {
  const latestMs = catchUpMs + ON_TIME_MS;
  for (const targetMs of [catchUpMs, latestMs]) {
    const result = fillBreak({
      ...ordinary,
      planned: { offsetMs: null, targetMs },
      hardLimitMs: Math.min(
        ordinary.hardLimitMs ?? Infinity,
        latestMs,
        MOST_CATCH_UP_MS,
      ),
      mayRepeatClips: true,
    });
    if (hasInfomercialAt(ordinary.startsAt + breakLength(result.filled))) {
      return result;
    }
  }
  return null;
}

/**
 * Whether the break after a program may be the catch-up block: the program was
 * airing when the infomercial window opened and has ended inside it, and the
 * channel lines up with the clock. It is decided from these instants alone, so
 * chunked generation cannot change it.
 */
function mayCatchUp(
  { entry, nightAt }: EntryBreaksRequest,
  { settings, hasCommercialsOrFiller }: AdTimeRequest,
  programEndsAt: number,
): boolean {
  if (settings.clockAlignment === "never" || !hasCommercialsOrFiller) {
    return false;
  }
  const night = nightAt(programEndsAt);
  return (
    night !== null &&
    entry.startsAt < night.opensAt &&
    night.opensAt < programEndsAt
  );
}

/**
 * The planned breaks, always ending with one after the program. One not planned
 * aims for nothing until it makes up what those inside miss, or catches up.
 */
function withBreakAfter(planned: readonly PlannedBreak[]): PlannedBreak[] {
  const last = planned.at(-1);
  return last?.offsetMs === null
    ? [...planned]
    : [...planned, { offsetMs: null, targetMs: 0 }];
}

/**
 * The break after a program, made longer or shorter by what the breaks inside
 * it missed, so the next program still starts when planned. One before a movie
 * that puts ads there keeps that break's cap.
 */
function withMissed(
  after: PlannedBreak,
  missedMs: number,
  isBesideMovie: boolean,
): PlannedBreak {
  const targetMs = Math.max(after.targetMs + missedMs, 0);
  return {
    ...after,
    targetMs: isBesideMovie
      ? Math.min(targetMs, MOST_BESIDE_MOVIE_MS)
      : targetMs,
  };
}

/** Whether a break could air anything, without which no entry has breaks. */
export function hasClips({ buckets, generatedPromos }: BreakInputs): boolean {
  return (
    generatedPromos !== undefined ||
    Object.values(buckets).some(
      (clips: ChannelBuckets[keyof ChannelBuckets]) => clips.length > 0,
    )
  );
}

/** What break planning needs to know about the program an entry airs. */
export function toProgram(
  { mediaItemId, durationMs, infomercialProgress }: GeneratedScheduleEntry,
  { movieIds }: BreakInputs,
): UpcomingProgram {
  // Only the infomercial window's entries carry its progress. A movie it airs
  // lines up like the rest, so it takes no movie's amount.
  const isInfomercial = infomercialProgress !== undefined;
  return {
    durationMs,
    isMovie: !isInfomercial && movieIds.has(mediaItemId),
    isInfomercial,
  };
}

/** When an entry's program ends, without the break after it. */
export function programEndsAt({
  endsAt,
  breaks,
}: GeneratedScheduleEntry): number {
  const last = breaks?.at(-1);
  return last?.offsetMs === null ? endsAt - breakLength(last) : endsAt;
}

/**
 * The program that follows the first, or undefined when none is known or a
 * reservation starts before it could air whole.
 */
function nextProgram({
  startsAt,
  programs: [first, next],
  reservationStartsAt,
}: AdTimeRequest): UpcomingProgram | undefined {
  if (first === undefined || next === undefined) return undefined;
  return reservationStartsAt === null ||
    fitsBefore(
      startsAt,
      first.durationMs + next.durationMs,
      reservationStartsAt,
    )
    ? next
    : undefined;
}
