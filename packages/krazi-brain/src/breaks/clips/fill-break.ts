import { offsetAt } from "../../calendar/local-time.js";
import { hash32 } from "../../schedule/seeded-hash.js";
import type {
  BreakClip,
  BucketClip,
  ChannelBuckets,
  FilledBreak,
  PlannedBreak,
} from "../contracts.js";
import { clipsAllowedAt } from "./clip-hours.js";
import {
  SHUFFLE_START,
  type ShuffleProgress,
  takeNext,
  type TurnVerdict,
} from "./shuffle-cycle.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** What one break hands to the next. */
interface ClipProgress {
  /**
   * Every clip of the last break that aired any, whichever bucket it came
   * from. It is kept once, not by shuffle: a shuffle that sits out for many
   * breaks would go on naming clips from one long past, and hold them back in
   * every other bucket they are in.
   */
  lastBreakMediaItemIds: readonly string[];
  /**
   * How far each shuffle has played, by cycle key. A bucket has one key,
   * except bumpers, which have one for each direction. A key that is absent
   * has not started.
   */
  shuffles: Readonly<Record<string, ShuffleProgress>>;
}

/** What a channel's first break starts from. */
export const CLIPS_START: ClipProgress = {
  lastBreakMediaItemIds: [],
  shuffles: {},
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
  buckets: ChannelBuckets;
  progress: ClipProgress;
  longestBreakMinutes: number;
  /** The most the break may last when a reservation follows, or null. */
  hardLimitMs: number | null;
  /**
   * When the programs either side of this one end, without the breaks after
   * them; null when there is none. They decide which break is nearest an hour.
   */
  previousProgramEndsAt: number | null;
  nextProgramEndsAt: number | null;
}

/**
 * Fills one break from the channel's buckets and returns it with the progress
 * the next break starts from. Bumpers, the promo, and the station ID are
 * placed first and count toward the length; filler and commercials then bring
 * the break as close to its target as whole clips in shuffle order can. The
 * same request always gives the same clips.
 */
export function fillBreak(request: FillBreakRequest): {
  filled: FilledBreak;
  progress: ClipProgress;
} {
  const { planned, startsAt, timeZone, channelSeed, buckets } = request;
  const limitMs = request.hardLimitMs ?? Infinity;
  const isAllowed = clipsAllowedAt(startsAt, timeZone);
  const lastBreak = new Set(request.progress.lastBreakMediaItemIds);
  let { shuffles } = request.progress;
  let placed: ReadonlySet<string> = new Set();
  let lengthMs = 0;

  /**
   * Places the next clip of one shuffle that `judge` lets play, within its
   * hours, and never one already in the break. One the last break aired is
   * placed only when no other can be. Returns nothing, and uses up no turn,
   * when none can. Unless told otherwise it takes one clip that fits the hard
   * limit, and holds those too long for it.
   */
  function place(
    kind: BreakClip["kind"],
    cycleKey: string,
    clips: readonly BucketClip[],
    judge: (clip: BucketClip) => TurnVerdict = takesOne(),
  ): BreakClip[] {
    const next = takeNext(
      clips,
      hash32(`clips:${channelSeed}:${cycleKey}`),
      shuffles[cycleKey] ?? SHUFFLE_START,
      (clip) => {
        if (!isAllowed(clip)) return "lose_turn";
        return placed.has(clip.mediaItemId) ? "hold" : judge(clip);
      },
      lastBreak,
    );
    if (next === null) return [];
    const { mediaItemId, durationMs } = next.item;
    shuffles = { ...shuffles, [cycleKey]: next.progress };
    placed = new Set([...placed, mediaItemId]);
    lengthMs += durationMs;
    return [{ mediaItemId, kind, durationMs }];
  }

  /**
   * Places clips while more than `leaveMs` is left and the next one brings the
   * break closer to its target than `missWithout` would. The shuffle does not
   * skip ahead for a better fit, with one exception: a clip that would not
   * help, or would pass the hard limit, even before any of these is placed is
   * held for another break, or it would block its bucket for good.
   */
  function placeWhileCloser(
    kind: BreakClip["kind"],
    clips: readonly BucketClip[],
    leaveMs: number,
    missWithout: () => number = leftMs,
  ): BreakClip[] {
    const chosen: BreakClip[] = [];
    let helpsAtFirst: ((clip: BucketClip) => boolean) | undefined;
    while (leftMs() > leaveMs) {
      const helpsNow = helps(missWithout());
      const helpsFirst = (helpsAtFirst ??= helpsNow);
      const next = place(kind, kind, clips, (clip) => {
        if (!helpsFirst(clip)) return "hold";
        return helpsNow(clip) ? "play" : "stop";
      });
      if (next.length === 0) break;
      chosen.push(...next);
    }
    return chosen;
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
  function helps(missMs: number): (clip: BucketClip) => boolean {
    const [toTargetMs, toLimitMs] = [leftMs(), limitMs - lengthMs];
    return ({ durationMs }) =>
      durationMs <= toLimitMs && durationMs - toTargetMs < missMs;
  }

  /** How much of the target is still to fill. */
  function leftMs(): number {
    return planned.targetMs - lengthMs;
  }

  /** Places commercials in all the time that is left. */
  function placeCommercials(): BreakClip[] {
    return placeWhileCloser("commercial", buckets.commercials, 0);
  }

  /**
   * How far from its target the break would end with commercials alone from
   * here. They are placed to find out, then taken back.
   */
  function missWithCommercials(): number {
    const before = { shuffles, placed, lengthMs };
    placeCommercials();
    const missMs = Math.abs(leftMs());
    ({ shuffles, placed, lengthMs } = before);
    return missMs;
  }

  /** Places a bumper from the shuffle of those that can face this way. */
  function placeBumper(direction: "out" | "in"): BreakClip[] {
    return place(
      "bumper",
      `bumper:${direction}`,
      buckets.bumpers.filter(
        (bumper) => bumper.direction === null || bumper.direction === direction,
      ),
    );
  }

  const isMidShow = planned.offsetMs !== null;
  // Between shows a bumper airs only where nothing else could fill the break.
  const hasTimeFillers = buckets.commercials.length + buckets.filler.length > 0;
  const goingOut = isMidShow || !hasTimeFillers ? placeBumper("out") : [];
  const comingBack = isMidShow ? placeBumper("in") : [];
  const promo = place("promo", "promo", buckets.promos);
  const stationId =
    !isMidShow && isNearestAnHour(request)
      ? place("station_id", "station_id", buckets.stationIds)
      : [];

  const filler = isMidShow
    ? []
    : placeWhileCloser(
        "filler",
        buckets.filler,
        request.longestBreakMinutes * MINUTE_MS,
        missWithCommercials,
      );
  const helpsAtFirst = helps(leftMs());
  const commercials = placeCommercials();
  const hasCommercialLeft = buckets.commercials.some(
    (clip) =>
      isAllowed(clip) && !placed.has(clip.mediaItemId) && helpsAtFirst(clip),
  );
  // With no commercial left that this break can take, filler airs instead.
  if (!isMidShow && !hasCommercialLeft) {
    filler.push(...placeWhileCloser("filler", buckets.filler, 0));
  }

  return {
    filled: {
      offsetMs: planned.offsetMs,
      clips: [
        ...goingOut,
        ...filler,
        ...commercials,
        ...promo,
        ...comingBack,
        ...stationId,
      ],
    },
    progress: {
      lastBreakMediaItemIds:
        placed.size > 0 ? [...placed] : request.progress.lastBreakMediaItemIds,
      shuffles,
    },
  };
}

/**
 * Whether a between-shows break is the one nearest its closest local hour,
 * so each hour gets at most one station ID. The sooner of two equally near
 * breaks takes it, or neither would.
 */
function isNearestAnHour({
  startsAt,
  timeZone,
  previousProgramEndsAt,
  nextProgramEndsAt,
}: FillBreakRequest): boolean {
  const offset = offsetAt(startsAt, timeZone);
  const hour = Math.round((startsAt + offset) / HOUR_MS) * HOUR_MS - offset;
  const distance = Math.abs(startsAt - hour);
  return (
    (previousProgramEndsAt === null ||
      distance < Math.abs(previousProgramEndsAt - hour)) &&
    (nextProgramEndsAt === null ||
      distance <= Math.abs(nextProgramEndsAt - hour))
  );
}
