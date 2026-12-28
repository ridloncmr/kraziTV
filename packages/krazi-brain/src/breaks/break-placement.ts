import {
  ABOUT_AS_CLOSE_MS,
  LEAST_BETWEEN_BREAKS_MS,
  MOST_BESIDE_MOVIE_MS,
  MOST_BREAK_GROWTH,
} from "./ad-amounts.js";
import type {
  BreakPoint,
  BreakSettings,
  PlannedBreak,
  UpcomingProgram,
} from "./contracts.js";

const MINUTE_MS = 60_000;

/** Everything one program's breaks are placed from. */
export interface BreakPlacementRequest {
  program: UpcomingProgram;
  /** The program's own ad time, from `planAdTime`. */
  adTimeMs: number;
  /** The program's trusted break points, in any order. */
  breakPoints: readonly BreakPoint[];
  settings: BreakSettings;
  /**
   * The half of the next program's ad time that airs before it, when that is a
   * movie on `before_and_after_only`; otherwise zero.
   */
  nextMovieShareMs: number;
  /** A program inside a reservation gets no breaks. */
  isInReservation: boolean;
  /** Filler never airs inside a show, so without these no break does either. */
  hasCommercials: boolean;
  /** Whether a break with no ad time would still have something to air. */
  hasPromoBumperOrStationId: boolean;
}

/**
 * Decides where one program's breaks go and how long each aims to be, in the
 * order they air. The break after the program is the only one before the next,
 * so whatever cannot air inside joins it.
 */
export function placeBreaks(request: BreakPlacementRequest): PlannedBreak[] {
  if (request.isInReservation) return [];
  const inside = placeInside(request);
  const targetMs = afterTarget(request, inside);
  return targetMs > 0 || request.hasPromoBumperOrStationId
    ? [...inside, { offsetMs: null, targetMs }]
    : inside;
}

/**
 * The breaks inside the program. One is held back to air after it unless there
 * is only one. When points are missing, those left share the missing breaks'
 * time, so the break after grows only once they reach their limit.
 */
function placeInside(request: BreakPlacementRequest): PlannedBreak[] {
  const { program, adTimeMs, breakPoints, settings, hasCommercials } = request;
  if (
    adTimeMs <= 0 ||
    !hasCommercials ||
    settings.commercialsAir === "between_shows_only" ||
    airsOnlyAround(program, settings)
  ) {
    return [];
  }
  const longestMs = settings.longestBreakMinutes * MINUTE_MS;
  const count = Math.ceil(adTimeMs / longestMs);
  const wanted = Math.max(count - 1, 1);
  const offsets = chooseOffsets(program, breakPoints, wanted);
  const insideMs = (adTimeMs * wanted) / count;
  const targetMs = Math.floor(
    Math.min(insideMs / offsets.length, longestMs * MOST_BREAK_GROWTH),
  );
  return offsets.map((offsetMs) => ({ offsetMs, targetMs }));
}

/** The ad time the break after the program aims for. */
function afterTarget(
  { program, adTimeMs, settings, nextMovieShareMs }: BreakPlacementRequest,
  inside: readonly PlannedBreak[],
): number {
  const splits = airsOnlyAround(program, settings);
  const own = splits
    ? Math.round(adTimeMs / 2)
    : adTimeMs - inside.reduce((sum, { targetMs }) => sum + targetMs, 0);
  const total = own + nextMovieShareMs;
  return splits || nextMovieShareMs > 0
    ? Math.min(total, MOST_BESIDE_MOVIE_MS)
    : total;
}

/** Whether this is a movie whose ads the owner wants kept out of it. */
function airsOnlyAround(
  { isMovie }: UpcomingProgram,
  { movieBreaks }: BreakSettings,
): boolean {
  return isMovie && movieBreaks === "before_and_after_only";
}

/** A run of chosen offsets, and how far in all they are from even spacing. */
interface Run {
  offsets: readonly number[];
  distance: number;
}

/**
 * Picks up to `wanted` points, as many as fit the least time apart, nearest in
 * total to even spacing. The whole run is weighed together, because taking the
 * nearest point to each place in turn can leave no room for the next.
 */
function chooseOffsets(
  { durationMs, isMovie }: UpcomingProgram,
  breakPoints: readonly BreakPoint[],
  wanted: number,
): readonly number[] {
  const apart = LEAST_BETWEEN_BREAKS_MS[isMovie ? "movie" : "show"];
  const points = breakPoints.toSorted((a, b) => a.offsetMs - b.offsetMs);
  const count = Math.min(wanted, mostThatFit(points, apart));
  let runs: Run[] = [{ offsets: [], distance: 0 }];
  for (let place = 1; place <= count; place += 1) {
    const ideal = (durationMs * place) / (count + 1);
    runs = points.flatMap(({ offsetMs, hasBlackOrSilence }) => {
      const before = nearestRun(
        runs.filter(
          ({ offsets }) => offsetMs - (offsets.at(-1) ?? -Infinity) >= apart,
        ),
      );
      if (before === undefined) return [];
      const distance =
        Math.abs(offsetMs - ideal) +
        (hasBlackOrSilence ? 0 : ABOUT_AS_CLOSE_MS);
      return [
        {
          offsets: [...before.offsets, offsetMs],
          distance: before.distance + distance,
        },
      ];
    });
  }
  return nearestRun(runs)?.offsets ?? [];
}

/** The run nearest to even spacing; the earlier one on a tie. */
function nearestRun(runs: readonly Run[]): Run | undefined {
  return runs.reduce<Run | undefined>(
    (best, run) =>
      best === undefined || run.distance < best.distance ? run : best,
    undefined,
  );
}

/** The most of these ascending points that can all hold a break. */
function mostThatFit(points: readonly BreakPoint[], apart: number): number {
  let count = 0;
  let last = -Infinity;
  for (const { offsetMs } of points) {
    if (offsetMs - last < apart) continue;
    count += 1;
    last = offsetMs;
  }
  return count;
}
