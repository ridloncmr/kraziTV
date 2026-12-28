import { hash32 } from "../schedule/seeded-hash.js";
import type {
  PromoCandidate,
  PromoChoice,
  PromoFile,
  PromoSpot,
} from "./contracts.js";
import { excerptStart } from "./excerpt-start.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** An airing sooner than this after the promo is too close to advertise. */
const LEAST_AHEAD_MS = 30 * MINUTE_MS;

/**
 * An airing later than this after the promo is too far off. The schedule
 * reaches 72 hours past now, so this much past a spot is always generated
 * about a day before the spot airs.
 */
const MOST_AHEAD_MS = 2 * DAY_MS;

/** A shorter file has no room for an excerpt well clear of its ending. */
const LEAST_DURATION_MS = 2 * MINUTE_MS;

/** How many of the latest promos have their shows left out. */
const PROMOS_BEFORE_REPEAT = 3;

/** The classes a promo advertises, best first. A later episode is not one. */
const CLASSES_BEST_FIRST: readonly PromoCandidate["airingClass"][] = [
  "reservation_start",
  "movie",
  "first_episode",
];

/** Everything one spot's promo is chosen from. */
interface ChoosePromoRequest {
  spot: PromoSpot;
  /** The channel's persisted seed, which the choice with no time comes from. */
  channelSeed: number;
  /**
   * The channel's airings after the spot, in any order. Leave out infomercials,
   * which are never advertised and which nothing here can tell apart.
   */
  candidates: readonly PromoCandidate[];
  /** The show each earlier promo advertised, oldest first. */
  previousShowKeys: readonly string[];
  /**
   * Files of the lineup's promotable shows, for when no airing can be
   * advertised. Leave out shows that air only under a rule, which may be out of
   * season.
   */
  lineup: readonly PromoFile[];
}

/**
 * Chooses what a held spot advertises: the soonest airing of the best class,
 * or else a show from the lineup with no time claimed, or null when there is
 * neither. The same request always gives the same choice.
 */
export function choosePromo(request: ChoosePromoRequest): PromoChoice | null {
  const airing = chooseAiring(request);
  if (airing !== undefined) return toChoice(airing, airing.startsAt);
  const file = chooseFromLineup(request);
  return file === undefined ? null : toChoice(file, null);
}

/**
 * The soonest airing in the best class that has one. Shows promoted lately are
 * left out unless that leaves nothing, since repeating one beats claiming no
 * time.
 */
function chooseAiring({
  spot,
  candidates,
  previousShowKeys,
}: ChoosePromoRequest): PromoCandidate | undefined {
  const allowed = candidates.filter(
    (candidate) =>
      canShow(candidate, spot) &&
      candidate.startsAt >= spot.startsAt + LEAST_AHEAD_MS &&
      candidate.startsAt <= spot.startsAt + MOST_AHEAD_MS &&
      (candidate.mayBePromoted ||
        candidate.airingClass === "reservation_start"),
  );
  const recent = previousShowKeys.slice(-PROMOS_BEFORE_REPEAT);
  const fresh = allowed.filter(({ showKey }) => !recent.includes(showKey));
  return bestAiring(fresh) ?? bestAiring(allowed);
}

/** The soonest of the best class present, or undefined when none is of any. */
function bestAiring(
  candidates: readonly PromoCandidate[],
): PromoCandidate | undefined {
  const soonestFirst = candidates.toSorted((a, b) => a.startsAt - b.startsAt);
  for (const best of CLASSES_BEST_FIRST) {
    const found = soonestFirst.find(({ airingClass }) => airingClass === best);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * A file from the lineup, by seed. The show is picked before the file, so a
 * long series is no likelier than a movie. A file in two assignments counts as
 * the one whose ID sorts first, so the stored assignment never depends on the
 * order the lineup comes in.
 */
function chooseFromLineup({
  spot,
  channelSeed,
  lineup,
}: ChoosePromoRequest): PromoFile | undefined {
  const seed = `promo:${channelSeed}:${spot.sequenceNumber}:${spot.breakIndex}`;
  const files = lineup.filter((file) => canShow(file, spot));
  const showKey = pickBySeed(new Set(files.map((file) => file.showKey)), seed);
  const ofShow = files.filter((file) => file.showKey === showKey);
  const mediaItemId = pickBySeed(
    ofShow.map((file) => file.mediaItemId),
    seed,
  );
  return ofShow
    .filter((file) => file.mediaItemId === mediaItemId)
    .toSorted((a, b) =>
      (a.assignmentId ?? "") < (b.assignmentId ?? "") ? -1 : 1,
    )[0];
}

/** Whether a promo in this spot could show an excerpt of a file at all. */
function canShow(file: PromoFile, spot: PromoSpot): boolean {
  return (
    file.isPlayable &&
    file.hasPicture &&
    file.durationMs >= LEAST_DURATION_MS &&
    file.showKey !== spot.showKey
  );
}

/**
 * Picks the key whose hash is lowest, so the order keys arrive in never
 * matters.
 */
function pickBySeed(keys: Iterable<string>, seed: string): string | undefined {
  let lowest: { key: string; hash: number } | undefined;
  for (const key of keys) {
    const hash = hash32(`${seed}:${key}`);
    if (
      lowest === undefined ||
      hash < lowest.hash ||
      (hash === lowest.hash && key < lowest.key)
    ) {
      lowest = { key, hash };
    }
  }
  return lowest?.key;
}

/** What the promo's clip stores about a chosen file. */
function toChoice(file: PromoFile, startsAt: number | null): PromoChoice {
  return {
    mediaItemId: file.mediaItemId,
    startsAt,
    showKey: file.showKey,
    showName: file.showName,
    assignmentId: file.assignmentId,
    excerptStartMs: excerptStart(file.durationMs, file.breakPointOffsetsMs),
  };
}
