import type { ScheduleMediaStatus } from "../schedule/contracts.js";

/**
 * What packaging needs to know about a program's file. kraziBrain carries it
 * from the catalog to the signal port and never decides anything from it.
 */
interface SourceFacts {
  video: {
    codec: string;
    width: number;
    height: number;
    sampleAspectRatio: { num: number; den: number } | null;
    fieldOrder: "progressive" | "interlaced" | null;
    fieldOrderSource: "header" | "detected" | null;
    frameRate: { num: number; den: number } | null;
  } | null;
  audio: { channels: number; channelLayout: string | null } | null;
}

/**
 * The owner's values for facts about a program's file, which win over what the
 * scan found. Carried to the signal port as `SourceFacts` is.
 */
interface SourceHints {
  interlaced: boolean | null;
  shape: "4:3" | "16:9" | null;
  playSafe: boolean;
}

/** The catalog facts about one entry's media that playout needs, as stored. */
export interface PlayoutMedia {
  path: string;
  status: ScheduleMediaStatus;
  durationMs: number | null;
  hasAudio: boolean | null;
  /** Null for media cataloged before video detection; treated as video. */
  hasVideo: boolean | null;
  /** Null until a scan records them. */
  sourceFacts: SourceFacts | null;
  /** Null when the owner has given none. */
  sourceHints: SourceHints | null;
}

/** One persisted schedule entry with its media, read in one snapshot. */
export interface PlayoutEntry {
  id: string;
  mediaItemId: string;
  title: string;
  startsAt: number;
  endsAt: number;
  createdAt: number;
  updatedAt: number;
  media: PlayoutMedia;
}

/** A reservation's half-open range: all off-air derivation knows of it. */
export interface ReservedTimeRange {
  startsAt: number;
  endsAt: number;
}

/**
 * Where a channel stream worker continues from (ADR 0024): a program by its
 * schedule entry, or planned off-air time by its end, which stays fixed while
 * it airs even if purge moves its start.
 */
export type PlayoutCursor =
  | { kind: "program"; scheduleEntryId: string }
  | { kind: "off_air"; endsAt: number };

/** One program a channel transmits, derived from one schedule entry. */
export interface ProgramPlayoutItem {
  type: "program";
  channelId: string;
  scheduleRevision: number;
  /** The source entry's ID: the item's identity and program cursor. */
  scheduleEntryId: string;
  mediaItemId: string;
  /** Internal packaging input; public responses omit it. */
  mediaPath: string;
  /** Internal packaging input; public responses omit it. */
  hasAudio: boolean;
  /** Internal packaging input: false means packaging renders black video. */
  hasVideo: boolean;
  /** Internal packaging input; public responses omit it. Null when unknown. */
  sourceFacts: SourceFacts | null;
  /** Internal packaging input; public responses omit it. Null when none. */
  sourceHints: SourceHints | null;
  title: string;
  startsAt: number;
  endsAt: number;
  /** The media's playable length, which can differ from its airtime. */
  durationMs: number;
  startOffsetMs: number;
  createdAt: number;
  updatedAt: number;
}

/**
 * Planned off-air time (ADR 0024): non-guide transmission covering time a
 * reservation explains. Its end is when guide-visible programming resumes.
 */
export interface OffAirPlayoutItem {
  type: "off_air";
  channelId: string;
  scheduleRevision: number;
  startsAt: number;
  endsAt: number;
}

/**
 * One thing on a channel's playout timeline: a program or planned off-air time.
 */
export type PlayoutItem = ProgramPlayoutItem | OffAirPlayoutItem;

interface FollowingPlayoutBase {
  channelId: string;
  scheduleRevision: number;
}

/**
 * The contiguous playable items after a cursor, possibly none, or
 * `stale_entry` when regeneration deleted the cursor's entry or off-air time.
 */
export type FollowingPlayout =
  | (FollowingPlayoutBase & {
      status: "selected";
      items: readonly PlayoutItem[];
    })
  | (FollowingPlayoutBase & {
      status: "stale_entry";
      items: readonly [];
    });

/** The current playout item with the join offset for a viewer tuning now. */
type CurrentPlayoutItem = PlayoutItem & { offsetMs: number };

interface ChannelStateBase {
  channelId: string;
  scheduleRevision: number;
  evaluatedAt: number;
}

/** What a channel is transmitting at one instant, or why it transmits nothing. */
export type ChannelState =
  | (ChannelStateBase & {
      kind: "current";
      currentItem: CurrentPlayoutItem;
      nextItem: PlayoutItem | null;
    })
  | (ChannelStateBase & {
      kind: "no_current";
      currentItem: null;
      nextItem: null;
      reason: "schedule_gap";
    })
  | (ChannelStateBase & {
      kind: "no_current";
      currentItem: null;
      nextItem: null;
      reason: "media_unavailable";
      /** The covering entry whose media cannot be transmitted. */
      scheduleEntryId: string;
    });
