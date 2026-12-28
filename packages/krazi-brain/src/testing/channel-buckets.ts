import type {
  BucketClip,
  BumperClip,
  ChannelBuckets,
} from "../breaks/contracts.js";

const SECOND_MS = 1000;

/** A channel that airs nothing in its breaks, for a test to fill one bucket of. */
export const EMPTY_BUCKETS: ChannelBuckets = {
  commercials: [],
  filler: [],
  promos: [],
  bumpers: [],
  stationIds: [],
};

/** Builds `count` clips of `seconds` each, named `<prefix>-0`, `<prefix>-1`, ... */
export function bucketClips(
  prefix: string,
  count: number,
  seconds = 30,
  hours: BucketClip["hours"] = null,
): BucketClip[] {
  return Array.from({ length: count }, (_, index) => ({
    mediaItemId: `${prefix}-${index}`,
    durationMs: seconds * SECOND_MS,
    hours,
  }));
}

/**
 * Builds `count` five-second bumpers that all face one way, or either, for
 * every program unless `madeFor` says which.
 */
export function bumperClips(
  prefix: string,
  count: number,
  direction: BumperClip["direction"],
  madeFor?: BumperClip["madeFor"],
): BumperClip[] {
  return bucketClips(prefix, count, 5).map((clip) => ({
    ...clip,
    direction,
    ...(madeFor === undefined ? {} : { madeFor }),
  }));
}
