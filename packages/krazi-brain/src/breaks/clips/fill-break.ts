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
  /** Null until the filler that goes ahead of them is in. */
  let commercials: BreakClip[] | null = null;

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
  function helps(missMs: number): (clip: BucketClip) => boolean {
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

  // Between shows the next place is filler's while more than the longest break
  // is left, and again once the commercials have stopped, for whatever reason.
  const longestMs = request.longestBreakMinutes * MINUTE_MS;
  const placeFiller = whileCloser("filler", buckets.filler, missWithoutFiller);
  const filler: BreakClip[] = [];
  while (leftMs() > 0) {
    const isFillersPlace =
      !isMidShow && (commercials !== null || leftMs() > longestMs);
    const next = isFillersPlace ? placeFiller() : [];
    filler.push(...next);
    if (next.length > 0) continue;
    if (commercials !== null) break;
    commercials = placeCommercials();
  }

  return {
    filled: {
      offsetMs: planned.offsetMs,
      clips: [
        ...goingOut,
        ...filler,
        ...(commercials ?? []),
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
