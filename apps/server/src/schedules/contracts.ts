import type {
  AssignmentSkip,
  RuleSkip,
  GeneratedBlock,
  GeneratedScheduleEntry,
  MarathonSettings,
  PlaybackMode,
  ProgrammingUnschedulableReason,
  RestorableEntry,
  ScheduleMedia,
} from "@krazitv/krazi-brain";
import type { FastifyBaseLogger } from "fastify";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";

/**
 * The per-call logger a schedule mutation writes to: `request.log` from
 * routes, `server.log` from hooks. Passed per call because the service is
 * built before the Fastify logger exists.
 */
export type ScheduleLog = Pick<FastifyBaseLogger, "info" | "warn">;

/** Why a schedule input changed or a channel regenerated; logged with each affected channel's outcome. */
export type ScheduleChangeReason =
  | "assignment_created"
  | "assignment_changed"
  | "assignment_deleted"
  | "assignments_reordered"
  | "marathon_settings_changed"
  | "break_settings_changed"
  | "rule_created"
  | "rule_changed"
  | "rule_deleted"
  | "rules_reordered"
  | "reservation_created"
  | "reservation_changed"
  | "reservation_deleted"
  | "reservation_ended_early"
  | "bucket_changed"
  | "programming_timezone_changed"
  | "programming_rebuilt"
  | "membership_changed"
  | "collection_converted"
  | "collection_deleted"
  | "clip_types_changed"
  | "bumper_directions_changed"
  | "media_removed"
  | "collection_maintained"
  | "ordering_changed"
  | "progress_reset"
  | "manual";

/**
 * Writes a scheduling input inside the schedule transaction at its effective
 * time, and names the channels whose schedules the write affects.
 * `interruptedChannelIds` names the affected channels whose airing entry
 * the user explicitly chose to interrupt; ADR 0003 allows nothing else to.
 * `afterRegeneration` runs in the same transaction once the affected channel's
 * first chunk is written, for work that needs the regenerated schedule. Only a
 * change that affects one channel may have one, since the rest of several
 * channels are rebuilt after the commit. It receives the
 * channels whose revision this commit already advanced, so it never
 * advances one twice (ADR 0003).
 */
export type ScheduleInputChange<T> = (
  trx: Kysely<DatabaseSchema>,
  effectiveNow: number,
) => Promise<{
  value: T;
  affectedChannelIds: readonly string[];
  interruptedChannelIds?: readonly string[];
  afterRegeneration?: (
    trx: Kysely<DatabaseSchema>,
    advancedChannelIds: ReadonlySet<string>,
  ) => Promise<void>;
}>;

/** A channel's persisted schedule bookkeeping. */
export interface ScheduleState {
  channelId: string;
  seed: number;
  anchorTime: number;
  lastGeneratedThrough: number;
  nextSequenceNumber: number;
  scheduleRevision: number;
  /**
   * Advances with every commit that changes the planned programming a
   * reservation preview shows: a regeneration, an interruption, or a
   * reservation write. Unlike the schedule revision, coverage extension
   * leaves it alone, so a save from a preview survives a guide read.
   */
  programmingRevision: number;
  /** Seeds kraziPlan's decisions; independent of the collection playback `seed`. */
  programmingSeed: number;
  /** Fresh rebuilds so far; each starts new programming decisions. */
  rebuildCount: number;
  /**
   * How the schedule must still be rebuilt after an input change that committed
   * without it, keeping what airs or interrupting it; null when nothing waits.
   */
  pendingRebuild:
    | { kind: "regenerate" }
    /** Interrupts this entry only, and only while it airs (ADR 0003). */
    | { kind: "interrupt"; scheduleEntryId: string }
    | null;
  /** The effective time of the last schedule mutation. */
  updatedAt: number;
}

export type EnsureCoverageResult =
  | { kind: "channel_not_found" }
  | { kind: "disabled" }
  /** The API reports the same reasons. */
  | { kind: "unschedulable"; reason: ProgrammingUnschedulableReason }
  | { kind: "covered"; scheduleRevision: number; generatedThrough: number }
  /** The requested instant lies past the request limit; nothing is written. */
  | { kind: "through_out_of_range"; latestThrough: number };

/** One chunk committed entries but coverage still falls short of the target. */
export type ChunkResult = EnsureCoverageResult | { kind: "extended" };

/** A channel cleared to generate: it exists, is enabled, and its target is in range. */
export interface ChannelAdmission {
  kind: "admitted";
  state: ScheduleState | undefined;
  effectiveNow: number;
  target: number;
}

/** The first check that refused a channel generation, in check order. */
export type AdmissionFailure = Extract<
  EnsureCoverageResult,
  { kind: "channel_not_found" | "disabled" | "through_out_of_range" }
>;

/** Where one chunk of generation starts, with the seeds its decisions hash. */
export interface ChunkStart extends Pick<
  ScheduleState,
  "seed" | "programmingSeed" | "rebuildCount"
> {
  startsAt: number;
  nextSequenceNumber: number;
  /**
   * Whether every future entry is generated from this chunk on, as after a
   * regeneration or for a first schedule, so the order it uses is the one
   * the schedule follows. An extension appends to entries an older order
   * may have produced, so it never records one.
   */
  recordsOrder: boolean;
  /** The entries it generates in place of; none for an extension. */
  replaced: readonly DeletedEntry[];
}

/** An entry a regeneration deleted: its bookkeeping, and what aired when. */
export interface DeletedEntry extends RestorableEntry {
  id: string;
  startsAt: number;
  endsAt: number;
}

/** Entries and progress one chunk wrote, before the caller records state. */
export type WrittenChunk =
  | {
      kind: "written";
      lastGeneratedThrough: number;
      nextSequenceNumber: number;
      insertedEntryCount: number;
    }
  | Extract<EnsureCoverageResult, { kind: "unschedulable" }>;

/** What one regeneration removed and rebuilt; logged once it commits. */
interface Regeneration {
  /** Where the rebuilt entries start. */
  boundary: number;
  /** The start of the airing entry an interrupt deleted, when one did. */
  interruptedFrom?: number | undefined;
  deletedEntryCount: number;
  insertedEntryCount: number;
  /** Where coverage had already ended, when the regeneration repaired a gap. */
  uncoveredFrom?: number | undefined;
}

/** A channel's first chunk inside a transaction, with its regeneration when one ran. */
export interface ChannelChunk {
  channelId: string;
  result: ChunkResult;
  /** Whether the chunk advanced the channel's schedule revision. */
  revisionAdvanced?: boolean | undefined;
  regeneration?: Regeneration | undefined;
}

/**
 * How a schedule entry reads as a program in a guide, worded from its
 * media's effective content facts: an episode under its series title with
 * its own title and numbers, a movie under its TMDB title, and either with
 * its description, genres, and poster. Media with no facts reads by the
 * entry's own title alone. Derived at read time and never persisted, so a
 * correction shows on the next read.
 */
export interface GuideProgram {
  title: string;
  /** An episode's own title, under the series title. */
  subTitle: string | null;
  description: string | null;
  /** First air or release as stored: `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`. */
  releaseDate: string | null;
  kind: "movie" | "episode" | null;
  genres: string[];
  /** TMDB's poster at guide width; the client loads the image from TMDB. */
  posterUrl: string | null;
  /** An episode's place in its series, by the numbers the owner sees. */
  episode: {
    season: number;
    episode: number;
    /** The last episode a multi-episode file holds, else its only one. */
    lastEpisode: number | null;
  } | null;
}

/** One persisted schedule entry, in epoch milliseconds. */
export interface ScheduleEntry {
  id: string;
  channelId: string;
  mediaItemId: string;
  title: string;
  startsAt: number;
  endsAt: number;
  durationMs: number;
  sequenceNumber: number;
  programmingBlockId: string | null;
  mediaCollectionId: string | null;
  playbackMode: PlaybackMode | null;
  playbackIndex: number | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * A channel's entries overlapping a window, read in one snapshot with the
 * revision they belong to, and the planned off-air intervals between them,
 * which are coverage the guide shows as **Off air**, never entries. The
 * revision is null before the first generation.
 */
export interface ScheduleWindow {
  scheduleRevision: number | null;
  entries: ScheduleEntry[];
  /** Each one ends when guide-visible programming resumes. */
  offAirIntervals: { startsAt: number; endsAt: number }[];
}

/**
 * What a programming preview shows: the turn a regeneration from now would
 * continue, then the turns it would start, their entries, and the
 * assignments its rounds would skip, with the marathon settings that drew
 * any marathons. Nothing in it is persisted.
 */
export type ProgrammingPreview =
  | { kind: "channel_not_found" }
  | { kind: "unschedulable"; reason: ProgrammingUnschedulableReason }
  | {
      kind: "preview";
      continuedTurn: GeneratedBlock | undefined;
      marathons: MarathonSettings;
      blocks: GeneratedBlock[];
      entries: GeneratedScheduleEntry[];
      skips: AssignmentSkip[];
      /** Rules each previewed block's decision passed over. */
      ruleSkips: (RuleSkip & { blockId: string })[];
      /** The configuration the preview was generated from. */
      configurationRevision: number;
      /** Where it begins: when what is airing ends, or now while nothing is. */
      startsAt: number;
      /** The programming timezone its programs lined up in. */
      timeZone: string;
    };

/**
 * What a collection preview explains: an assigned collection's members in
 * saved order, the mode its assignment plays it in, and its next entries.
 */
export interface CollectionPreview {
  playbackMode: PlaybackMode;
  members: ScheduleMedia[];
  upcoming: ScheduleEntry[];
}

/** One collection a channel plays in one playback mode. */
export interface ProgressScope {
  channelId: string;
  mediaCollectionId: string;
  playbackMode: PlaybackMode;
}
