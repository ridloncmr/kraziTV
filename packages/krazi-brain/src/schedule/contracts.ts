import type { ShuffleProgress } from "../breaks/clips/shuffle-cycle.js";
import type { ClipProgress, FilledBreak } from "../breaks/contracts.js";

/**
 * Every way a collection-sourced block can order its collection. The one
 * list of values: the server's request validation and persisted columns
 * derive from it, so a new mode cannot be accepted before it is scheduled.
 */
export const PLAYBACK_MODES = [
  "chronological",
  "episode",
  "release",
  "random",
] as const;

/** How a collection-sourced block orders its collection. */
export type PlaybackMode = (typeof PLAYBACK_MODES)[number];

/** The playback modes that order by content metadata, so a metadata write can change what they play. */
export const METADATA_PLAYBACK_MODES = [
  "episode",
  "release",
] as const satisfies readonly PlaybackMode[];

/** A media item's catalog status. */
export type ScheduleMediaStatus = "available" | "missing" | "probe_failed";

/**
 * The catalog facts about one media item that scheduling needs. The
 * ordering facts are effective content metadata, with the owner's
 * corrections already applied; each is null when unknown, and always null
 * for an extra.
 */
export interface ScheduleMedia {
  id: string;
  title: string;
  status: ScheduleMediaStatus;
  durationMs: number | null;
  /** Null when the series is unknown or the owner renamed it away from TMDB's. */
  seriesTmdbId: number | null;
  seriesName: string | null;
  seasonNumber: number | null;
  /** The first episode a multi-episode file holds. */
  episodeNumber: number | null;
  /** `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`, at the precision it was stored with; an episode's own air date. */
  releaseDate: string | null;
  /**
   * True when programming passes over it, as it does a clip that only an
   * automatic collection picked up. It stays among a collection's members, so
   * progress keeps its place however many are passed over or taken back.
   */
  isPassedOver: boolean;
}

/** One member of an ordered view, with what the preview flags about it. */
export interface OrderedMember {
  media: ScheduleMedia;
  /** Metadata could not place it, so it follows in saved order. */
  unresolved: boolean;
  /** Episode order: the first member of its series group. */
  startsSeriesGroup: boolean;
  /** Another member identifies the same series, season, and episode. */
  duplicateEpisode: boolean;
}

/** A programming block's source, with its media resolved from the catalog. */
export type ScheduleSource =
  | {
      kind: "collection";
      programmingBlockId: string;
      mediaCollectionId: string;
      playbackMode: PlaybackMode;
      /** Collection members in explicit membership order. */
      members: readonly ScheduleMedia[];
    }
  | {
      kind: "media_item";
      programmingBlockId: string;
      media: ScheduleMedia;
    };

/**
 * How far a channel has advanced through one media collection in one
 * playback mode. Ordered modes use only the last selection; random uses
 * the selection index and the reset count. A selection field the mode does
 * not use stays at its `NO_PROGRESS` value.
 */
export interface PlaybackProgress {
  /** Ordered modes: the last media item selected, or null before the first. */
  lastMediaItemId: string | null;
  /** Ordered modes: the ordered position that item held, or null before the first. */
  lastPosition: number | null;
  /** Random: the selection index the next pick consumes. */
  nextSelectionIndex: number;
  /**
   * How many times the owner has reset this progress. Random's seed counts
   * it, so each random progress reset starts a new order; ordered modes
   * ignore it.
   */
  resetCount: number;
}

/** Progress through a collection a channel has never played in a mode. */
export const NO_PROGRESS: PlaybackProgress = Object.freeze({
  lastMediaItemId: null,
  lastPosition: null,
  nextSelectionIndex: 0,
  resetCount: 0,
});

/** How far a channel has played through its Infomercials bucket. */
export interface InfomercialProgress {
  shuffle: ShuffleProgress;
  /** When the last one started, which tells whether a night has aired any yet. */
  lastStartedAt: number;
}

/** Why a source cannot produce any schedule entry. */
export type UnschedulableReason =
  "empty_collection" | "no_schedulable_members" | "media_item_unschedulable";

/** One schedule entry before persistence assigns its ID and channel. */
export interface GeneratedScheduleEntry {
  mediaItemId: string;
  title: string;
  startsAt: number;
  /** When the next program may start, after this one's media and breaks. */
  endsAt: number;
  /** The media's own length, without breaks. */
  durationMs: number;
  /** The breaks that air with it, in order; absent when it has none. */
  breaks?: readonly FilledBreak[];
  /**
   * The channel's clip progress after its breaks, for regeneration to restore;
   * absent before any clip has aired.
   */
  clipProgress?: ClipProgress;
  /**
   * The Infomercials bucket's progress after it, for regeneration to restore;
   * only an entry the infomercial window aired carries it.
   */
  infomercialProgress?: InfomercialProgress;
  sequenceNumber: number;
  programmingBlockId: string;
  mediaCollectionId: string | null;
  playbackMode: PlaybackMode | null;
  playbackIndex: number | null;
}

/**
 * The collection bookkeeping of an entry regeneration deleted or kept: what
 * it selected, and the collection, mode, and position or index it consumed.
 */
export type RestorableEntry = Pick<
  GeneratedScheduleEntry,
  | "sequenceNumber"
  | "mediaItemId"
  | "mediaCollectionId"
  | "playbackMode"
  | "playbackIndex"
>;

/**
 * What one channel's progress through one collection and mode is worked out
 * from: its last progress reset and the programs regeneration keeps.
 */
export interface ProgressSource {
  mediaCollectionId: string;
  playbackMode: PlaybackMode;
  /** The first entry generated after the last reset; earlier entries hold pre-reset progress. Null without one. */
  resetSequenceNumber: number | null;
  /** How many resets there have been, which restored progress carries. */
  resetCount: number;
  /**
   * The latest program the channel keeps or has aired of it that is still in
   * the collection, naming the item that holds its place there now: the one
   * that aired, or another file of the same content once that one left.
   */
  latestKept: RestorableEntry | undefined;
}

/** One collection's progress in one playback mode, as generation and regeneration write it. */
export interface CollectionProgress {
  mediaCollectionId: string;
  playbackMode: PlaybackMode;
  progress: PlaybackProgress;
}

/**
 * How far one programming turn has run toward its size: a program count, or
 * an airtime target in milliseconds. The turn is complete once `accumulated`
 * meets or passes `target`.
 */
export interface TurnSize {
  kind: "programs" | "airtime";
  target: number;
  accumulated: number;
}

export type GenerationResult =
  | { kind: "unschedulable"; reason: UnschedulableReason }
  | {
      kind: "generated";
      entries: GeneratedScheduleEntry[];
      progress: PlaybackProgress;
      nextSequenceNumber: number;
      /** The end of the last entry, or `startsAt` when none was generated. */
      generatedThrough: number;
      /** The turn the call was given, with what its entries added. */
      turn?: TurnSize | undefined;
      /** Whether it stopped because the next program would have ended past the hard end. */
      deferred: boolean;
    };
