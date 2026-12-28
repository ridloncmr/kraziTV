import type { GeneratedScheduleEntry } from "../schedule/contracts.js";
import { fitsBefore } from "../schedule/schedule-policy.js";
import { adTimeBefore, MOST_BESIDE_MOVIE_MS } from "./ad-amounts.js";
import { type AdTimeRequest, planAdTime, roomForBreaks } from "./ad-time.js";
import { placeBreaks } from "./break-placement.js";
import { breakLength, CLIPS_START, fillBreak } from "./clips/fill-break.js";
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
  channelSeed: number;
  timeZone: string;
  inputs: BreakInputs;
}

/**
 * Returns an entry with its breaks: how much ad time it gets, where that goes,
 * and the clips that fill it. Its end moves out by exactly what the clips last.
 * Every entry carries the clip progress as it leaves it, breaks or none, so
 * regeneration can resume after any of them.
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
    hasCommercialsOrFiller:
      buckets.commercials.length + buckets.filler.length > 0,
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
    breakPoints: inputs.breakPoints.get(entry.mediaItemId) ?? [],
    settings,
    nextMovieShareMs,
    isInReservation: request.isInReservation,
    hasCommercials: buckets.commercials.length > 0,
    hasPromoBumperOrStationId:
      buckets.promos.length +
        buckets.bumpers.length +
        buckets.stationIds.length >
      0,
  });

  const roomMs = roomForBreaks(adTime);
  const breaks: FilledBreak[] = [];
  let progress =
    previous === undefined
      ? inputs.progress
      : (previous.clipProgress ?? CLIPS_START);
  let breaksMs = 0;
  let missedMs = 0;
  for (const place of withBreakAfter(planned)) {
    const plan =
      place.offsetMs === null
        ? withMissed(place, missedMs, nextMovieShareMs > 0)
        : place;
    const startsAt =
      entry.startsAt + (plan.offsetMs ?? entry.durationMs) + breaksMs;
    const result = fillBreak({
      planned: plan,
      startsAt,
      timeZone: request.timeZone,
      channelSeed: request.channelSeed,
      buckets,
      progress,
      longestBreakMinutes: settings.longestBreakMinutes,
      hardLimitMs: roomMs === null ? null : roomMs - breaksMs,
      previousProgramEndsAt:
        previous === undefined
          ? inputs.previousProgramEndsAt
          : programEndsAt(previous),
      nextProgramMs: next?.durationMs ?? null,
    });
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
    // A break that airs anything names its clips, so none named means none yet.
    ...(progress.lastBreakMediaItemIds.length > 0
      ? { clipProgress: progress }
      : {}),
  };
}

/**
 * The planned breaks, always ending with one after the program when any go
 * inside it. That one aims for nothing until it makes up what they miss.
 */
function withBreakAfter(planned: readonly PlannedBreak[]): PlannedBreak[] {
  const last = planned.at(-1);
  return last === undefined || last.offsetMs === null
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

/** Whether any bucket holds a clip, without which no entry has breaks. */
export function hasClips(buckets: ChannelBuckets): boolean {
  return Object.values(buckets).some(
    (clips: ChannelBuckets[keyof ChannelBuckets]) => clips.length > 0,
  );
}

/** What break planning needs to know about the program an entry airs. */
export function toProgram(
  { mediaItemId, durationMs }: GeneratedScheduleEntry,
  { movieIds }: BreakInputs,
): UpcomingProgram {
  return { durationMs, isMovie: movieIds.has(mediaItemId) };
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
