import type { Readable } from "node:stream";

import type { SignalErrorCode } from "../errors.js";
import type {
  BroadcastProfile,
  PackagingPlan,
  StationBug,
} from "../krazi-morph/contracts.js";
import type {
  CanvasSource,
  ChannelId,
  MediaItemId,
  ScheduleEntryId,
  SourceFacts,
  SourceHints,
} from "../playout/contracts.js";
import type { DurationMs, TimestampMs } from "../runtime/clock.js";

/** One program, segment, or clip a session transmits from its media. */
type ProgramSignalItem = {
  kind: "program";
  channelId: ChannelId;
  scheduleEntryId: ScheduleEntryId;
  mediaItemId: MediaItemId;
  mediaPath: string;
  /** Precomputed source layout; packaging must not probe provider media. */
  hasAudio: boolean;
  /** False for audio-only media, which is packaged over black video. */
  hasVideo: boolean;
  /** Null when unknown, which packaging must handle without guessing. */
  sourceFacts: SourceFacts | null;
  /** The owner's corrections to those facts; null when there are none. */
  sourceHints: SourceHints | null;
  /**
   * What to take the canvas and frame rate from instead of this file. Null for
   * a program, which airs on its own.
   */
  canvasSource: CanvasSource | null;
  /**
   * What a clip's volume is matched by: how loud its file is, and the program
   * around it, in LUFS. `ownLufs` is null when not measured; `programLufs` is
   * null then too, and in the break after a program. Null for a program, whose
   * volume is never changed.
   */
  clipLoudness: { ownLufs: number | null; programLufs: number | null } | null;
  /**
   * The logo to draw over it; absent for none. Whoever builds the item decides
   * which ones get it.
   */
  stationBug?: StationBug;
  /** When the schedule starts it. Only reported; packaging never times by it. */
  startsAt: TimestampMs;
  /**
   * Where in the media the item begins, which a viewer may join it past. What
   * comes before is not part of it, so the join backlog never reaches there.
   */
  startOffsetMs: DurationMs;
  /** Absolute source-media position where this item starts emitting. */
  mediaOffsetMs: DurationMs;
  /**
   * When `mediaOffsetMs` is due on air: the boundary the item was selected for,
   * or the instant its tune or recovery was resolved. A process started without
   * a full lead before it reads ahead, so the item is not cut short by its own
   * startup.
   */
  airsAt: TimestampMs;
  /**
   * Maximum source-media emission time, not a promise to fill it: the next
   * commit or stop truncates the tail. The worker enforces the scheduled end,
   * not this value.
   */
  playDurationMs: DurationMs;
  /**
   * Black video and silence emitted after the media when it is shorter than
   * its airtime, so the signal stays continuous to the boundary.
   */
  blackTailMs: DurationMs;
  /**
   * Whether its media has more after this item ends. A part of a program goes on
   * after its break from exactly there, so none of its end may be left out.
   */
  stopsMidMedia: boolean;
};

/**
 * Planned off-air time as kraziBrain chose it (ADR 0024): black video showing
 * `message` over silence for `airtimeMs`. No media input; packaging never
 * decides its timing or wording.
 */
type OffAirSignalItem = {
  kind: "off_air";
  channelId: ChannelId;
  /** The text shown, already formatted, such as "Programming resumes at 8:00 PM". */
  message: string;
  /** When it starts. Only reported; packaging never times by it. */
  startsAt: TimestampMs;
  airtimeMs: DurationMs;
};

/** What a session transmits next: a program or planned off-air time. */
export type SignalPlayoutItem = ProgramSignalItem | OffAirSignalItem;

/**
 * Why an item could not air, as its log names it. It never carries FFmpeg's
 * own message, which can name a file path.
 */
export type ItemFailure = {
  code: Extract<
    SignalErrorCode,
    "media_unavailable" | "packaging_start_failed" | "packaging_failed"
  >;
  /** Narrows the code; absent when only FFmpeg knows. */
  reason?: ItemFailureReason;
};

/** Why the session itself gave up on an item. Live Monitor words each one. */
export type ItemFailureReason =
  "premature_exit" | "item_readiness_timeout" | "output_stalled";

/** What a session is sending at one instant, for a screen that explains it. */
export type RunningBroadcast = {
  /** The scheduled item, which stays the same while a stand-in covers it. */
  item:
    | {
        kind: "program";
        scheduleEntryId: ScheduleEntryId;
        mediaItemId: MediaItemId;
        startsAt: TimestampMs;
        /** Null when unknown. */
        sourceFacts: SourceFacts | null;
      }
    | { kind: "off_air"; startsAt: TimestampMs };
  /**
   * How what airs now is encoded: a software retry's own plan after one, and
   * the card's while a stand-in airs.
   */
  plan: PackagingPlan;
  /** Why a stand-in airs in the item's place; null while the item itself does. */
  standIn: ItemFailure | null;
};

export interface SignalPackager {
  /** The session keeps `broadcastProfile` for every item until it stops. */
  start(
    initialItem: SignalPlayoutItem,
    broadcastProfile: BroadcastProfile,
  ): SignalSession;
}

export interface SignalPreparation {
  /**
   * Synchronously and irrevocably makes this item the session's output,
   * starting it and truncating the previous item. If the previous item ended
   * first, output stays open and idle until this commit. A preparation whose
   * process already failed commits its stand-in. Throws once a discard has
   * begun, whether or not it has finished.
   */
  commit(): void;
  /** Releases an uncommitted preparation. This operation is idempotent. */
  discard(): Promise<void>;
}

export interface SignalSession {
  /** Resolves only after usable initialization and media output exists. */
  readonly ready: Promise<void>;
  /**
   * Settles only when the whole session ends through stop or fatal failure.
   * Ending an individual item, or any FFmpeg process that served it, is
   * internal to the session and must not settle completion. An item whose
   * media is missing, or whose process fails before or after its commit or
   * falls silent while airing, airs a stand-in card until the next commit
   * instead (ADR 0020); only a stand-in that fails too is fatal.
   */
  readonly completion: Promise<void>;
  readonly output: Readable;
  prepare(item: SignalPlayoutItem): Promise<SignalPreparation>;
  /**
   * What the output carries now, read from what the session already holds. A
   * preparation changes it only at its commit. Says nothing useful once the
   * session has ended.
   */
  describe(): RunningBroadcast;
  /**
   * The session alone owns release of what it prepares; the worker stops it
   * concurrently with its transition loop and relies on stop to end any
   * preparation that loop is still waiting for.
   * Once called, an in-flight prepare() rejects with `packaging_stopped` and an
   * in-flight discard() settles before stop settles, and later prepare() calls
   * reject. Stop resolves only after every FFmpeg process, including one
   * still stopping after a commit, has exited; a failed stop may be retried.
   * After stop, discard() is a no-op and commit() throws.
   */
  stop(): Promise<void>;
}
