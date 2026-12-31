import { offsetAt } from "../../calendar/local-time.js";
import { type HeldPromoClip, PROMO_LENGTH_MS } from "../../promos/contracts.js";
import { hash32 } from "../../schedule/seeded-hash.js";
import type {
  BreakClip,
  BucketClip,
  ChannelBuckets,
  ClipProgress,
  FilledBreak,
  GeneratedPromos,
  PlannedBreak,
} from "../contracts.js";
import { bumpersFor, MOST_BREAKS_HELD_BACK } from "./bumpers-for.js";
import { clipsAllowedAt } from "./clip-hours.js";
import {
  SHUFFLE_START,
  takeNext,
  takeNextHoldingAtMost,
  type TurnVerdict,
} from "./shuffle-cycle.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** What a channel's first break starts from. */
export const CLIPS_START: ClipProgress = {
  lastBreakMediaItemIds: [],
  shuffles: {},
};

/**
 * Whether a channel has aired any clip its shuffles must remember. The last
 * break's list cannot say, because a break with only a held spot empties it.
 */
export function hasClipProgress({ shuffles }: ClipProgress): boolean {
  return Object.keys(shuffles).length > 0;
}

/** The promo clip a break holds until something is chosen for it. */
const HELD_SPOT: HeldPromoClip = {
  mediaItemId: null,
  kind: "promo",
  durationMs: PROMO_LENGTH_MS,
  promo: null,
};

/** Everything the clips of one break are chosen from. */
export interface FillBreakRequest {
  planned: PlannedBreak;
  /** When the break starts. A clip's hours are checked at this instant. */
  startsAt: number;
  /** The programming timezone, for clip hours and the top of the hour. */
  timeZone: string;
  /** The channel's persisted seed, which every shuffle's order comes from. */
  channelSeed: number;
  /** The series of the program the break belongs to, or null when it has none. */
  programSeriesKey: string | null;
  /** The program's show, or null when it is not known, and no spot is held. */
  programShowKey: string | null;
  buckets: ChannelBuckets;
  /** The channel's generated promos, or null when it makes none. */
  generatedPromos: GeneratedPromos | null;
  progress: ClipProgress;
  longestBreakMinutes: number;
  /**
   * The most the break may last, or null when nothing limits it. A reservation
   * ahead, the infomercial window's **To**, and the catch-up block each do.
   */
  hardLimitMs: number | null;
  /**
   * Whether commercials and filler may air again once each allowed one has.
   * Only the catch-up block may, or a channel with few would stay late.
   */
  mayRepeatClips: boolean;
  /**
   * When the program before this one's ended, without the break after it, and
   * how long the next program is; null when there is none. They decide which
   * break is nearest an hour.
   */
  previousProgramEndsAt: number | null;
  nextProgramMs: number | null;
}

/** A break with its clips, and the progress the next break starts from. */
interface FillResult {
  filled: FilledBreak;
  progress: ClipProgress;
}

/**
 * Fills one break from the channel's buckets and returns it with the progress
 * the next break starts from. The same request always gives the same clips.
 * A station ID stays only if the break is still nearest an hour at the length
 * it came to, because clips can run out before the target and bring the next
 * program's end nearer.
 */
export function fillBreak(request: FillBreakRequest): FillResult {
  const { planned, startsAt, previousProgramEndsAt, nextProgramMs } = request;
  const hour = nearestHour(request);
  const distance = Math.abs(startsAt - hour);
  if (
    planned.offsetMs === null &&
    request.buckets.stationIds.length > 0 &&
    (previousProgramEndsAt === null ||
      distance < Math.abs(previousProgramEndsAt - hour))
  ) {
    const result = chooseClips(request, true);
    const lengthMs = breakLength(result.filled);
    // The sooner of two equally near breaks takes it, or neither would.
    if (
      nextProgramMs === null ||
      distance <= Math.abs(startsAt + lengthMs + nextProgramMs - hour)
    ) {
      return result;
    }
  }
  return chooseClips(request, false);
}

/**
 * Chooses a break's clips. Bumpers, the promo, and the station ID are placed
 * first and count toward the length; filler and commercials then bring the
 * break as close to its target as whole clips in shuffle order can.
 */
function chooseClips(
  request: FillBreakRequest,
  airsStationId: boolean,
): FillResult {
  const { planned, startsAt, timeZone, channelSeed, buckets } = request;
  const limitMs = request.hardLimitMs ?? Infinity;
  const isAllowed = clipsAllowedAt(startsAt, timeZone);
  const lastBreak = new Set(request.progress.lastBreakMediaItemIds);
  /**
   * Only the shuffles this break has played from. A channel can have hundreds,
   * one for each series, too many to copy with every clip.
   */
  let played: ClipProgress["shuffles"] = {};
  let placed: ReadonlySet<string> = new Set();
  let lengthMs = 0;
  /** Null until the filler that goes ahead of them is in. */
  let commercials: BreakClip[] | null = null;

  /**
   * Places the next clip of one shuffle that `judge` lets play, within its
   * hours, and never one already in the break unless repeats are let in. One
   * the last break aired is placed only when no other can be. Returns nothing,
   * and uses up no turn, when none can. Unless told otherwise it takes one clip
   * that fits the hard limit, holds those too long for it, and sets no limit on
   * how often the last break may hold one back.
   */
  function place(
    kind: BreakClip["kind"],
    cycleKey: string,
    clips: readonly BucketClip[],
    judge: (clip: BucketClip) => TurnVerdict = takesOne(),
    take: typeof takeNext<BucketClip> = takeNext,
  ): BreakClip[] {
    if (shortestMs(clips) > limitMs - lengthMs) return [];
    const next = take(
      clips,
      hash32(`clips:${channelSeed}:${cycleKey}`),
      played[cycleKey] ?? request.progress.shuffles[cycleKey] ?? SHUFFLE_START,
      (clip) => {
        if (!isAllowed(clip)) return "lose_turn";
        return placed.has(clip.mediaItemId) ? "hold" : judge(clip);
      },
      lastBreak,
    );
    if (next === null) return [];
    const { mediaItemId, durationMs } = next.item;
    played = { ...played, [cycleKey]: next.progress };
    placed = new Set([...placed, mediaItemId]);
    lengthMs += durationMs;
    return [{ mediaItemId, kind, durationMs }];
  }

  /**
   * Returns a function that places the next clip of one bucket when it ends by
   * the target, or runs past it by less than `missWithout`, and otherwise
   * nothing. The shuffle does not skip ahead for a better fit, so the clip
   * that would not help keeps its turn and stops the search. One that could not
   * help, or was too long for the hard limit, even when the first of these was
   * asked for is held for another break instead, or it would block its bucket
   * for good.
   */
  function whileCloser(
    kind: BreakClip["kind"],
    clips: readonly BucketClip[],
    missWithout: () => number,
  ): () => BreakClip[] {
    let helpedFirst: ((clip: BucketClip) => boolean) | null = null;
    return () => {
      const helpsNow = helps(missWithout());
      const couldHelp = (helpedFirst ??= helpsNow);
      // Where the shortest is no help, none is, and asking each of a large
      // bucket in turn took most of a run's time.
      if (!helpsNow({ durationMs: shortestMs(clips) })) return [];
      return place(kind, kind, clips, (clip) => {
        if (helpsNow(clip)) return "play";
        return couldHelp(clip) ? "stop" : "hold";
      });
    };
  }

  /** Takes the first clip that fits, and holds any before it. */
  function takesOne(): (clip: BucketClip) => TurnVerdict {
    const fits = helps(Infinity);
    return (clip) => (fits(clip) ? "play" : "hold");
  }

  /**
   * Whether a clip placed now would fit under the hard limit and help the
   * break: always when it ends by the target, and past it only when that is
   * nearer than `missMs`.
   */
  function helps(
    missMs: number,
  ): (clip: Pick<BucketClip, "durationMs">) => boolean {
    const [toTargetMs, toLimitMs] = [leftMs(), limitMs - lengthMs];
    return ({ durationMs }) =>
      durationMs <= toLimitMs &&
      (durationMs <= toTargetMs || durationMs - toTargetMs < missMs);
  }

  /** How much of the target is still to fill. */
  function leftMs(): number {
    return planned.targetMs - lengthMs;
  }

  /** Places commercials until the next would not bring the break closer. */
  function placeCommercials(): BreakClip[] {
    const placeNext = whileCloser("commercial", buckets.commercials, leftMs);
    const chosen: BreakClip[] = [];
    for (let next = placeNext(); next.length > 0; next = placeNext()) {
      chosen.push(...next);
    }
    return chosen;
  }

  /**
   * How far from its target the break would end with no more filler. Before
   * the commercials are in, they are placed to find out, then taken back.
   */
  function missWithoutFiller(): number {
    if (commercials !== null) return leftMs();
    const before = { played, placed, lengthMs };
    placeCommercials();
    const missMs = Math.abs(leftMs());
    ({ played, placed, lengthMs } = before);
    return missMs;
  }

  /**
   * Places filler and commercials, each clip once, and returns them in the
   * order they air. Between shows the next place is filler's while more than
   * the longest break is left, and again once the commercials have stopped,
   * for whatever reason.
   */
  function placeTimeFillers(): BreakClip[] {
    const longestMs = request.longestBreakMinutes * MINUTE_MS;
    const placeFiller = whileCloser(
      "filler",
      buckets.filler,
      missWithoutFiller,
    );
    const filler: BreakClip[] = [];
    commercials = null;
    while (leftMs() > 0) {
      const isFillersPlace =
        !isMidShow && (commercials !== null || leftMs() > longestMs);
      const next = isFillersPlace ? placeFiller() : [];
      filler.push(...next);
      if (next.length > 0) continue;
      if (commercials !== null) break;
      commercials = placeCommercials();
    }
    return [...filler, ...(commercials ?? [])];
  }

  /** Places a bumper from the shuffle of those that can serve this break. */
  function placeBumper(direction: "out" | "in"): BreakClip[] {
    const { cycleKey, clips, limitsHolding } = bumpersFor(
      buckets.bumpers,
      direction,
      request.programSeriesKey,
    );
    return place(
      "bumper",
      cycleKey,
      clips,
      takesOne(),
      limitsHolding ? takeBumper : takeNext,
    );
  }

  /** Holds a spot where a promo for another show may air and one fits. */
  function holdSpot(): HeldPromoClip[] {
    const { generatedPromos } = request;
    if (
      generatedPromos === null ||
      !isAllowed(generatedPromos) ||
      !hasOtherShow(generatedPromos, request.programShowKey) ||
      !helps(Infinity)(HELD_SPOT)
    ) {
      return [];
    }
    lengthMs += HELD_SPOT.durationMs;
    return [HELD_SPOT];
  }

  /** Places the owner's next promo, unless only one the last break aired can. */
  function placeUnrepeatedPromo(): BreakClip[] {
    const judge = takesOne();
    return place("promo", "promo", buckets.promos, (clip) =>
      lastBreak.has(clip.mediaItemId) ? "hold" : judge(clip),
    );
  }

  /**
   * Places the break's one promo: a held spot or the owner's next, by the
   * break's seed, or the other when the one chosen cannot air. An owner's promo
   * the last break aired gives way to a spot, since no clip airs in two breaks
   * running while another could. The owner's shuffle moves only when one of
   * theirs airs.
   */
  function placePromo(): FilledBreak["clips"] {
    const isOwnersTurn =
      hash32(`promo-spot:${channelSeed}:${startsAt}`) % 2 === 0;
    const owners = isOwnersTurn ? placeUnrepeatedPromo() : [];
    if (owners.length > 0) return owners;
    const spot = holdSpot();
    return spot.length > 0 ? spot : place("promo", "promo", buckets.promos);
  }

  const isMidShow = planned.offsetMs !== null;
  // Between shows a bumper airs only where nothing else could fill the break.
  const goingOut =
    isMidShow || !hasCommercialsOrFiller(buckets) ? placeBumper("out") : [];
  const comingBack = isMidShow ? placeBumper("in") : [];
  const promo = placePromo();
  const stationId = airsStationId
    ? place("station_id", "station_id", buckets.stationIds)
    : [];

  // Of all it aired, only the last clip must wait once repeats are let in.
  const beforeTimeFillers = placed;
  const timeFillers = placeTimeFillers();
  /** Every clip placed before a repeat was let in, for the next break's sake. */
  let earlier: ReadonlySet<string> = new Set();
  let repeatsLetIn = false;
  while (request.mayRepeatClips && leftMs() > 0) {
    // Trying again first reaches any clip that one now too long stood before.
    const more = placeTimeFillers();
    timeFillers.push(...more);
    const last = timeFillers.at(-1);
    if (more.length === 0 && (repeatsLetIn || last === undefined)) break;
    repeatsLetIn = more.length === 0;
    if (repeatsLetIn && last !== undefined) {
      earlier = new Set([...earlier, ...placed]);
      placed = new Set([...beforeTimeFillers, last.mediaItemId]);
    }
  }

  const chosen = [
    ...goingOut,
    ...timeFillers,
    ...promo,
    ...comingBack,
    ...stationId,
  ];
  return {
    filled: { offsetMs: planned.offsetMs, clips: chosen },
    progress: {
      // A break with only a held spot names nothing, but it did air.
      lastBreakMediaItemIds:
        chosen.length > 0
          ? [...new Set([...earlier, ...placed])]
          : request.progress.lastBreakMediaItemIds,
      shuffles: { ...request.progress.shuffles, ...played },
    },
  };
}

/** Whether a promo in a program's break could advertise a show besides its own. */
function hasOtherShow(
  { promotableShowKeys }: GeneratedPromos,
  programShowKey: string | null,
): boolean {
  if (programShowKey === null) return false;
  const isOwn = promotableShowKeys.has(programShowKey);
  return promotableShowKeys.size > (isOwn ? 1 : 0);
}

/**
 * Whether a channel has anything to fill a break's time with. Its other clips
 * air once a break at most, so without these no break has a length to reach.
 */
export function hasCommercialsOrFiller({
  commercials,
  filler,
}: ChannelBuckets): boolean {
  return commercials.length > 0 || filler.length > 0;
}

// The shortest clip of each bucket already looked through, by its array, which
// always holds the same clips.
const shortestByBucket = new WeakMap<readonly BucketClip[], number>();

/** How long a bucket's shortest clip is; Infinity when it is empty. */
function shortestMs(clips: readonly BucketClip[]): number {
  const known = shortestByBucket.get(clips);
  if (known !== undefined) return known;
  const shortest = clips.reduce(
    (least, { durationMs }) => Math.min(least, durationMs),
    Infinity,
  );
  shortestByBucket.set(clips, shortest);
  return shortest;
}

/** How long a break lasts: exactly as long as its clips. */
export function breakLength({ clips }: FilledBreak): number {
  return clips.reduce((sum, { durationMs }) => sum + durationMs, 0);
}

/** Takes a bumper's turn, so that none is held back from a show for good. */
const takeBumper: typeof takeNext<BucketClip> = (
  clips,
  seed,
  progress,
  judge,
  avoid = new Set(),
) =>
  takeNextHoldingAtMost(
    MOST_BREAKS_HELD_BACK,
    clips,
    seed,
    progress,
    judge,
    avoid,
  );

/** The top of the local hour nearest a break's start; at half past, the next. */
function nearestHour({ startsAt, timeZone }: FillBreakRequest): number {
  const offset = offsetAt(startsAt, timeZone);
  return Math.round((startsAt + offset) / HOUR_MS) * HOUR_MS - offset;
}
