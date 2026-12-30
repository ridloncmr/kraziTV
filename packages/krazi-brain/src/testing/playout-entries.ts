import type {
  PlayoutClip,
  PlayoutEntry,
  PlayoutMedia,
} from "../playout/contracts.js";
import {
  type HeldPromoClip,
  PROMO_LENGTH_MS,
  type PromoChoice,
} from "../promos/contracts.js";

// 2026-01-01T00:00:00.000Z as a UTC millisecond default start.
const DEFAULT_STARTS_AT = 1_767_225_600_000;
const DEFAULT_DURATION_MS = 30 * 60 * 1000;

type PlayoutEntryOverrides = Partial<Omit<PlayoutEntry, "id" | "media">> & {
  media?: Partial<PlayoutMedia>;
};

/**
 * Builds a schedule entry whose media is playable and fills its airtime
 * unless a test overrides it, so each test states only the facts it is about.
 */
export function playoutEntry(
  id: string,
  overrides: PlayoutEntryOverrides = {},
): PlayoutEntry {
  const { media, ...entry } = overrides;
  return {
    id,
    mediaItemId: `media-${id}`,
    title: `Title ${id}`,
    startsAt: DEFAULT_STARTS_AT,
    endsAt: DEFAULT_STARTS_AT + DEFAULT_DURATION_MS,
    durationMs: media?.durationMs ?? DEFAULT_DURATION_MS,
    breaks: [],
    createdAt: DEFAULT_STARTS_AT,
    updatedAt: DEFAULT_STARTS_AT,
    ...entry,
    media: { ...playableMedia(id, DEFAULT_DURATION_MS), ...media },
  };
}

/** Builds a clip whose media is playable and as long as the clip was stored. */
export function playoutClip(
  id: string,
  kind: PlayoutClip["kind"],
  durationMs: number,
) {
  return {
    mediaItemId: `media-${id}`,
    title: `Title ${id}`,
    kind,
    durationMs,
    media: playableMedia(id, durationMs),
  } satisfies PlayoutClip;
}

/** A promo's place in a break that nothing was chosen for. */
export const HELD_PROMO: HeldPromoClip = {
  mediaItemId: null,
  kind: "promo",
  durationMs: PROMO_LENGTH_MS,
  promo: null,
};

/**
 * Builds a promo for an airing still on the schedule, showing 15 seconds from
 * five minutes into a playable half-hour file, unless a test overrides it.
 */
export function playoutPromo(
  id: string,
  {
    startsAt,
    isStillScheduled = true,
    media,
  }: {
    startsAt: PromoChoice["startsAt"];
    isStillScheduled?: boolean;
    media?: Partial<PlayoutMedia>;
  },
) {
  return {
    mediaItemId: null,
    kind: "promo",
    durationMs: PROMO_LENGTH_MS,
    promo: {
      mediaItemId: `media-${id}`,
      startsAt,
      showKey: `show-${id}`,
      showName: `Show ${id}`,
      assignmentId: `assignment-${id}`,
      excerptStartMs: 5 * 60 * 1000,
    },
    isStillScheduled,
    media: { ...playableMedia(id, DEFAULT_DURATION_MS), ...media },
  } satisfies PlayoutClip;
}

// Media kraziBrain can air, with nothing for packaging to act on.
function playableMedia(id: string, durationMs: number): PlayoutMedia {
  return {
    path: `/media/${id}.mkv`,
    status: "available",
    durationMs,
    hasAudio: true,
    hasVideo: true,
    sourceFacts: null,
    sourceHints: null,
    loudnessLufs: null,
  };
}

export const HALF_HOUR_MS = 30 * 60 * 1000;

// 2026-09-28T20:00:00.000Z, where back-to-back half-hour entries begin.
const HALF_HOURS_START_AT = Date.parse("2026-09-28T20:00:00.000Z");

/**
 * Builds the entry airing in the `index`th back-to-back half hour, with media
 * filling it unless overridden, so contiguity tests state positions, not times.
 */
export function halfHourPlayoutEntry(
  id: string,
  index: number,
  media: Partial<PlayoutMedia> = {},
): PlayoutEntry {
  const startsAt = HALF_HOURS_START_AT + index * HALF_HOUR_MS;
  return playoutEntry(id, {
    startsAt,
    endsAt: startsAt + HALF_HOUR_MS,
    media: { durationMs: HALF_HOUR_MS, ...media },
  });
}
