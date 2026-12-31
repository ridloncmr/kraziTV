import type { BroadcastProfile } from "../krazi-morph/contracts.js";
import type { DurationMs, TimestampMs } from "../runtime/clock.js";

export type ChannelId = string;
export type ScheduleEntryId = string;
export type MediaItemId = string;

/**
 * Where a worker continues from: one of a schedule entry's items by its
 * position among them, from 0 (ADR 0025), or planned off-air time by its end,
 * which stays fixed while it airs (ADR 0024).
 */
export type PlayoutCursor =
  | { kind: "program"; scheduleEntryId: ScheduleEntryId; position: number }
  | { kind: "off_air"; endsAt: TimestampMs };

/** Two positive integers kept apart, so 24000/1001 stays exact. */
type Ratio = { num: number; den: number };

/**
 * The facts about a program's file that packaging can plan from or report,
 * recorded by the catalog scan because packaging must not probe provider
 * media. A block is null when the file has no such stream or it was unreadable.
 */
export type SourceFacts = {
  video: {
    codec: string;
    /** Stored frame size, before the sample aspect ratio is applied. */
    width: number;
    height: number;
    sampleAspectRatio: Ratio | null;
    fieldOrder: "progressive" | "interlaced" | null;
    /** Whether the file's header or the scan's look at the picture said so. */
    fieldOrderSource: "header" | "detected" | null;
    frameRate: Ratio | null;
  } | null;
  audio: { channels: number; channelLayout: string | null } | null;
};

/**
 * The owner's values for facts about a program's file that the scan cannot
 * read reliably. Each wins over the matching source fact.
 */
export type SourceHints = {
  /** Null leaves the source facts' field order in charge. */
  interlaced: boolean | null;
  /** The picture's real shape inside black bars baked into the file. */
  shape: "4:3" | "16:9" | null;
  /** Airs the file in the channel's full fixed frame, ignoring the other hints. */
  playSafe: boolean;
};

/**
 * What is known of the program a clip's break belongs to, which decides the
 * canvas and frame rate the clip airs on (ADR 0025).
 */
export type CanvasSource = {
  sourceFacts: SourceFacts | null;
  sourceHints: SourceHints | null;
};

/** What a clip in a program's break is, and what it is fitted to. */
type SelectedClip = {
  /** Only named in logs and reports; packaging never decides by it. */
  kind: "commercial" | "filler" | "promo" | "bumper" | "station_id";
  /** The program its break belongs to, whose canvas it airs on. */
  canvasSource: CanvasSource;
  /**
   * The loudness of the program around it, in LUFS. Null in the break after a
   * program, and when not measured, where a typical loudness takes its place.
   */
  programLoudnessLufs: number | null;
};

/** A program, one segment of it, or a clip, to transmit from its media. */
type SelectedProgram = {
  kind: "program";
  channelId: ChannelId;
  scheduleEntryId: ScheduleEntryId;
  /** Its index among its entry's items, from 0. */
  position: number;
  scheduleRevision: number;
  mediaItemId: MediaItemId;
  mediaPath: string;
  /** Provider-neutral media inspection results used by downstream packaging. */
  hasAudio: boolean;
  hasVideo: boolean;
  /** Null until a scan records them. */
  sourceFacts: SourceFacts | null;
  /** Null when the owner has given none. */
  sourceHints: SourceHints | null;
  /** How loud the media is, in LUFS. Null when not measured. */
  loudnessLufs: number | null;
  /** Null for a program. */
  clip: SelectedClip | null;
  title: string;
  startsAt: TimestampMs;
  endsAt: TimestampMs;
  /** Where in the media there is nothing left of the item to play. */
  durationMs: DurationMs;
  /** Where in the media the item starts. */
  startOffsetMs: DurationMs;
};

/**
 * Planned off-air time kraziBrain chose: black video with `message`, already
 * worded and formatted by the adapter, until `endsAt`, when programming
 * resumes.
 */
type SelectedOffAir = {
  kind: "off_air";
  channelId: ChannelId;
  scheduleRevision: number;
  startsAt: TimestampMs;
  endsAt: TimestampMs;
  message: string;
};

/** What airs: a program or planned off-air time. */
export type SelectedPlayoutItem = SelectedProgram | SelectedOffAir;

export type CurrentPlayoutResult =
  | {
      status: "current";
      channelId: ChannelId;
      scheduleRevision: number;
      evaluatedAt: TimestampMs;
      /**
       * Where in the program's media to join; for off-air time, the join offset
       * into it.
       */
      mediaOffsetMs: DurationMs;
      item: SelectedPlayoutItem;
      /**
       * The channel's saved output settings, read with the item. Only a
       * starting session uses it; following items carry none, so a save never
       * changes a running broadcast.
       */
      broadcastProfile: BroadcastProfile;
    }
  | {
      status: "no_current";
      channelId: ChannelId;
      scheduleRevision: number;
      evaluatedAt: TimestampMs;
      reason: "schedule_gap" | "media_unavailable";
      scheduleEntryId?: ScheduleEntryId;
    };

export type FollowingPlayoutResult =
  | {
      status: "selected";
      channelId: ChannelId;
      scheduleRevision: number;
      items: readonly SelectedPlayoutItem[];
    }
  // The cursor the caller passed no longer names a program or off-air time.
  | {
      status: "stale_entry";
      channelId: ChannelId;
      scheduleRevision: number;
      items: readonly [];
    };

/** Each operation returns one complete, atomic schedule projection. */
export interface PlayoutProvider {
  getCurrent(
    channelId: ChannelId,
    atMs: TimestampMs,
  ): Promise<CurrentPlayoutResult>;
  getFollowing(
    channelId: ChannelId,
    after: PlayoutCursor,
    count: number,
  ): Promise<FollowingPlayoutResult>;
}
