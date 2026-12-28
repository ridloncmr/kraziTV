/**
 * How long every generated promo lasts. A break is built around this length
 * before anyone knows what the promo shows, so it never varies.
 */
export const PROMO_LENGTH_MS = 15_000;

/** A file a promo could show, and the show it belongs to. */
export interface PromoFile {
  mediaItemId: string;
  /** The media's own length, without breaks. */
  durationMs: number;
  isPlayable: boolean;
  hasPicture: boolean;
  /** Opaque here: programs with equal keys are the same show. */
  showKey: string;
  /** The show's name as the promo words it. */
  showName: string;
  /** The assignment it airs from; null when a reservation airs it. */
  assignmentId: string | null;
  /** The file's trusted break points, as offsets into it, in any order. */
  breakPointOffsetsMs: readonly number[];
}

/** An upcoming airing a promo might advertise. */
export interface PromoCandidate extends PromoFile {
  startsAt: number;
  /**
   * What makes it worth advertising. A movie is a movie wherever it falls in a
   * turn or a reservation, unless it opens the reservation. A later episode
   * follows another program in its turn or reservation, and is never advertised.
   */
  airingClass:
    "reservation_start" | "movie" | "first_episode" | "later_episode";
  /**
   * Whether the owner lets its show be promoted. Ignored for
   * `reservation_start`, and always true for a reservation's other programs,
   * because the owner's choice is about shows and not reservations.
   */
  mayBePromoted: boolean;
}

/** The held spot a promo is chosen for. */
export interface PromoSpot {
  /** When the promo will air. */
  startsAt: number;
  /** The show whose break it is in, which it never advertises. */
  showKey: string;
  /** Its entry's sequence number and its break's index there, which seed it. */
  sequenceNumber: number;
  breakIndex: number;
}

/**
 * What a promo advertises, as its clip stores it. It names the airing by file
 * and start and not by entry, because regeneration makes new entries for
 * airings that did not move.
 */
export interface PromoChoice {
  mediaItemId: string;
  /** When the advertised airing starts; null when the promo claims no time. */
  startsAt: number | null;
  showKey: string;
  showName: string;
  assignmentId: string | null;
  /** Where in the file the excerpt starts. */
  excerptStartMs: number;
}

/**
 * A generated promo in a break. It has no media item of its own, which tells it
 * from a promo out of the owner's bucket.
 */
interface GeneratedPromoClip {
  mediaItemId: null;
  kind: "promo";
  durationMs: typeof PROMO_LENGTH_MS;
}

/** A promo's place in a break before anything is chosen for it. */
export interface HeldPromoClip extends GeneratedPromoClip {
  promo: null;
}

/** A promo that knows what it advertises. */
export interface FilledPromoClip extends GeneratedPromoClip {
  promo: PromoChoice;
}
