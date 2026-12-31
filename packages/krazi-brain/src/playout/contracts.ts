import type { BreakClip } from "../breaks/contracts.js";
import type { FilledPromoClip } from "../promos/contracts.js";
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
  /**
   * How loud the file is, in LUFS. Null when not measured. Carried to the
   * signal port as `SourceFacts` is.
   */
  loudnessLufs: number | null;
}

/** A catalog clip as its entry stored it, with its media as it is now. */
interface PlayoutCatalogClip extends BreakClip {
  title: string;
  media: PlayoutMedia;
}

/** A filled promo as its entry stored it, with its media as it is now. */
interface PlayoutPromoClip extends FilledPromoClip {
  /** The advertised file. */
  media: PlayoutMedia;
  /**
   * Whether the channel still has an entry for the advertised file at the
   * advertised start, read in the entry's own snapshot. Regeneration can move
   * or drop the airing after the promo is chosen.
   */
  isStillScheduled: boolean;
}

/**
 * A clip with no file: a held promo, or one of an ended entry whose file a
 * purge deleted. It keeps its place and length, because the rest of the entry
 * is timed by them.
 */
interface PlayoutEmptyClip {
  mediaItemId: null;
  kind: BreakClip["kind"];
  durationMs: number;
  promo: null;
}

/** One clip of an entry's stored break. */
export type PlayoutClip =
  PlayoutCatalogClip | PlayoutPromoClip | PlayoutEmptyClip;

/** One of an entry's stored breaks. */
interface PlayoutBreak {
  /** The offset into the program's media, or null for the break after it. */
  offsetMs: number | null;
  /** In the order they air. */
  clips: readonly PlayoutClip[];
}

/** One persisted schedule entry with its media, read in one snapshot. */
export interface PlayoutEntry {
  id: string;
  mediaItemId: string;
  title: string;
  startsAt: number;
  /** When the next program may start, after this one's media and breaks. */
  endsAt: number;
  /**
   * The media's length when the entry was generated, which its segments are
   * worked out from whatever the media's length is now (ADR 0025).
   */
  durationMs: number;
  /** In the order they air; empty when it has none. */
  breaks: readonly PlayoutBreak[];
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
 * Where a channel stream worker continues from: an entry's item by its position
 * in the entry's expansion, from 0 (ADR 0025), or planned off-air time by its
 * end, which stays fixed while it airs even if purge moves its start (ADR 0024).
 */
export type PlayoutCursor =
  | { kind: "program"; scheduleEntryId: string; position: number }
  | { kind: "off_air"; endsAt: number };

/** What a program and a clip share: one file, or part of one, from an entry. */
interface EntryPlayoutItem {
  channelId: string;
  scheduleRevision: number;
  /** The entry it belongs to; with `position`, its identity and cursor. */
  scheduleEntryId: string;
  /** Its index in the entry's expansion, from 0. */
  position: number;
  /** Internal packaging input; public responses omit it. */
  hasAudio: boolean;
  /** Internal packaging input: false means packaging renders black video. */
  hasVideo: boolean;
  /** Internal packaging input; public responses omit it. Null when unknown. */
  sourceFacts: SourceFacts | null;
  /** Internal packaging input; public responses omit it. Null when none. */
  sourceHints: SourceHints | null;
  /** Internal packaging input; public responses omit it. Null when unknown. */
  loudnessLufs: number | null;
  title: string;
  startsAt: number;
  endsAt: number;
  /**
   * The whole media's length, which can differ from the item's airtime. In an
   * entry with breaks it is the length the entry was generated with. A filled
   * promo gives where its excerpt ends instead, and a held one its own length.
   */
  durationMs: number;
  /** Where in its media the item starts. */
  startOffsetMs: number;
  createdAt: number;
  updatedAt: number;
}

/** A program, or one segment of it between breaks. */
interface ProgramPlayoutItem extends EntryPlayoutItem {
  type: "program";
  mediaItemId: string;
  /** Internal packaging input; public responses omit it. */
  mediaPath: string;
}

/** What a promo says about the show it advertises, before it is worded. */
interface PlayoutPromo {
  showName: string;
  /**
   * The airing it advertises, or null when it claims no time, because none was
   * chosen or the schedule no longer has it.
   */
  airing: {
    startsAt: number;
    /** Whether it starts as the promo's own entry ends. */
    isNext: boolean;
  } | null;
}

/** One clip in a program's break. */
interface ClipPlayoutItem extends EntryPlayoutItem {
  type: "clip";
  /** Null for a clip with no file, such as a promo still held when it airs. */
  mediaItemId: string | null;
  /**
   * Internal packaging input; public responses omit it. Null for a clip with no
   * file, over which the stand-in airs.
   */
  mediaPath: string | null;
  /** Null for every clip but a filled promo. */
  promo: PlayoutPromo | null;
  clipKind: BreakClip["kind"];
  /**
   * The facts about the program its break belongs to, whose canvas it airs on,
   * the break after the program included. Its loudness is null there, because a
   * clip between programs is matched to neither. Internal packaging input.
   */
  show: Pick<PlayoutMedia, "sourceFacts" | "sourceHints" | "loudnessLufs">;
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
 * One thing on a channel's playout timeline: a program or one segment of it, a
 * clip in one of its breaks, which may be a promo's excerpt of a show, or
 * planned off-air time.
 */
export type PlayoutItem =
  ProgramPlayoutItem | ClipPlayoutItem | OffAirPlayoutItem;

interface FollowingPlayoutBase {
  channelId: string;
  scheduleRevision: number;
}

/**
 * The contiguous items after a cursor, possibly none, or `stale_entry` when the
 * cursor's entry, its position in it, or its off-air time is gone.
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

/**
 * The program that follows. Its end is left out because the item that starts it
 * may be only its first segment.
 */
type NextProgram = Pick<
  ProgramPlayoutItem,
  "type" | "scheduleEntryId" | "title" | "startsAt"
>;

/**
 * The program holding the airtime, as the guide lists it: its breaks included,
 * so it stays the same program while a clip airs.
 */
interface AiringProgram {
  title: string;
  startsAt: number;
  endsAt: number;
  /**
   * When the program comes back from the clip airing. Null while the program
   * itself airs, and in the break after it.
   */
  returnsAt: number | null;
}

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
      /** Null during planned off-air time. */
      program: AiringProgram | null;
      /**
       * What follows the program and its breaks, never one of its own clips:
       * another program or planned off-air time. Null as `nextItem` is.
       */
      nextProgram: NextProgram | OffAirPlayoutItem | null;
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
