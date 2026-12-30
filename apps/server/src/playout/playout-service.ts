import {
  assertFollowingCount,
  type ChannelState,
  type FollowingPlayout,
  type PlayoutCursor,
} from "@krazitv/krazi-brain";
import { SystemRuntime, type TimerScheduler } from "@krazitv/signal";
import type { Kysely } from "kysely";

import { readBroadcastProfile } from "../broadcast-profiles/broadcast-profile-repository.js";
import type { DatabaseSchema } from "../database/schema/database-schema.js";
import type { ScheduleLog } from "../schedules/contracts.js";
import { CoverageExtender } from "../schedules/extension/coverage-extender.js";
import type { ScheduleService } from "../schedules/schedule-service.js";
import type {
  CoverageRequirement,
  CurrentBroadcast,
  PlayoutFailure,
  PlayoutSnapshot,
  PlayoutSnapshotOptions,
  PlayoutSnapshotRead,
  PlayoutTimeline,
} from "./contracts.js";
import {
  isChannelStateStored,
  isFollowingStored,
  readChannelStateAt,
  readFollowing,
  readTimeline,
} from "./persistence/playout-reads.js";
import { readPlayoutSnapshot } from "./persistence/playout-snapshot.js";

interface PlayoutServiceOptions {
  /** Passed to every snapshot; a test pause point. */
  afterRevisionRead?: PlayoutSnapshotOptions["afterRevisionRead"];
  /** Times the extensions that follow a lookup; defaults to native timers. */
  timers?: TimerScheduler | undefined;
}

/**
 * The schedule writer a playout read ensures coverage through. Its clock is
 * the only clock playout reads, so a read evaluates the same time the write
 * generates coverage for.
 */
type CoverageWriter = Pick<
  ScheduleService,
  "ensureCoverage" | "isUnfinished" | "now"
>;

/**
 * Answers what a channel transmits from schedule snapshots. Never writes SQL
 * itself. A lookup of what airs now or next answers from what is stored when
 * that decides it, and a horizon it found short is extended afterwards, so
 * channels changing programs together never wait for each other's extensions.
 * Otherwise a snapshot that finds coverage short ends, `ensureCoverage` writes,
 * and exactly one more snapshot answers.
 */
export class PlayoutService {
  readonly #db: Kysely<DatabaseSchema>;
  readonly #schedules: CoverageWriter;
  readonly #extender: CoverageExtender;
  readonly #afterRevisionRead: PlayoutSnapshotOptions["afterRevisionRead"];

  // The snapshot hook and timers are injectable so tests can pause a read and
  // step through the wait before an extension.
  constructor(
    db: Kysely<DatabaseSchema>,
    schedules: CoverageWriter,
    options: PlayoutServiceOptions = {},
  ) {
    this.#db = db;
    this.#schedules = schedules;
    this.#extender = new CoverageExtender(
      schedules,
      options.timers ?? new SystemRuntime(),
    );
    this.#afterRevisionRead = options.afterRevisionRead;
  }

  /** Stops extending schedules, before the database closes. */
  shutdown(): Promise<void> {
    return this.#extender.shutdown();
  }

  /**
   * Derives the channel's state at `at`, or now when omitted: a program or
   * planned off-air time, with its join offset. The evaluation time is fixed
   * once, so the retry answers for the same instant, and a future `at`
   * ensures coverage through it.
   */
  async getCurrent(
    channelId: string,
    at: number | undefined,
    log: ScheduleLog,
  ): Promise<ChannelState | PlayoutFailure> {
    const evaluatedAt = at ?? this.#schedules.now();
    return this.#readCovered(
      channelId,
      log,
      {
        through: at,
        isStored: (trx) => isChannelStateStored(trx, channelId, evaluatedAt),
      },
      (trx, revision, anchorTime) =>
        readChannelStateAt(
          trx,
          { channelId, scheduleRevision: revision, anchorTime },
          evaluatedAt,
        ),
    );
  }

  /**
   * Derives the channel's state at `at` with its broadcast profile, for a
   * channel stream worker. One snapshot answers both, so a session never
   * starts an item with settings saved after that item was read.
   */
  async getCurrentBroadcast(
    channelId: string,
    at: number,
    log: ScheduleLog,
  ): Promise<CurrentBroadcast | PlayoutFailure> {
    const mayAnswerFirst = this.#extender.postpone(channelId);
    return this.#readCovered(
      channelId,
      log,
      {
        through: at,
        isStored: async (trx) =>
          mayAnswerFirst && isChannelStateStored(trx, channelId, at),
      },
      async (trx, revision, anchorTime) => ({
        kind: "broadcast",
        state: await readChannelStateAt(
          trx,
          { channelId, scheduleRevision: revision, anchorTime },
          at,
        ),
        broadcastProfile: await readBroadcastProfile(trx, channelId),
      }),
    );
  }

  /**
   * Selects up to `count` contiguous playable items, programs and planned
   * off-air time, after the cursor, for a channel stream worker to prepare.
   */
  async getFollowing(
    channelId: string,
    cursor: PlayoutCursor,
    count: number,
    log: ScheduleLog,
  ): Promise<FollowingPlayout | PlayoutFailure> {
    // A bad count is a programming error; reject it before any coverage write.
    assertFollowingCount(count);
    const mayAnswerFirst = this.#extender.postpone(channelId);
    return this.#readCovered(
      channelId,
      log,
      {
        isStored: async (trx) =>
          mayAnswerFirst && isFollowingStored(trx, channelId, cursor, count),
      },
      (trx, revision, anchorTime) =>
        readFollowing(
          trx,
          { channelId, scheduleRevision: revision, anchorTime },
          cursor,
          count,
        ),
    );
  }

  /**
   * Builds the playout timeline for `[start, end)` from one snapshot, with
   * coverage ensured through `end` first, so a window past the horizon is
   * never silently partial. Planned off-air time is listed beside programs. An
   * `end` past the request limit is refused.
   */
  async getTimeline(
    channelId: string,
    start: number,
    end: number,
    log: ScheduleLog,
  ): Promise<PlayoutTimeline | PlayoutFailure> {
    return this.#readCovered(
      channelId,
      log,
      { through: end },
      async (trx, revision, anchorTime) => ({
        kind: "timeline",
        channelId,
        scheduleRevision: revision,
        items: await readTimeline(
          trx,
          { channelId, scheduleRevision: revision, anchorTime },
          start,
          end,
        ),
      }),
    );
  }

  /**
   * Runs `read` in a snapshot covering a full horizon, or `through` when
   * later, or in one whose `isStored` says less is enough, which extends the
   * channel afterwards. On any other shortfall it ensures coverage once and
   * retries once against the first snapshot's target, so a moving clock never
   * makes the retry demand more than the write reached.
   */
  async #readCovered<T>(
    channelId: string,
    log: ScheduleLog,
    horizon: Omit<Extract<CoverageRequirement, { kind: "horizon" }>, "kind">,
    read: PlayoutSnapshotRead<T>,
  ): Promise<T | PlayoutFailure> {
    const { through, isStored } = horizon;
    const first = await this.#snapshot(
      channelId,
      {
        kind: "horizon",
        through,
        isStored: async (trx) =>
          isStored !== undefined &&
          !this.#schedules.isUnfinished(channelId) &&
          isStored(trx),
      },
      read,
    );
    if (first.kind === "ok" && first.fallsShort) {
      this.#extender.extendLater(channelId, log);
    }
    if (first.kind !== "coverage_needed") return unwrapSnapshot(first);

    const coverage = await this.#schedules.ensureCoverage(
      channelId,
      log,
      through,
    );
    if (coverage.kind === "covered" || coverage.kind === "unschedulable") {
      // An unschedulable channel still transmits whatever entries exist.
      const second = await this.#snapshot(
        channelId,
        coverage.kind === "covered"
          ? { kind: "target", target: first.target }
          : { kind: "none" },
        read,
      );
      return second.kind === "coverage_needed"
        ? { kind: "unavailable" }
        : unwrapSnapshot(second);
    }
    return coverage.kind === "channel_not_found"
      ? { kind: "not_found" }
      : coverage;
  }

  /** Takes one snapshot on this service's database, clock, and hook. */
  #snapshot<T>(
    channelId: string,
    coverage: CoverageRequirement,
    read: PlayoutSnapshotRead<T>,
  ): Promise<PlayoutSnapshot<T>> {
    return readPlayoutSnapshot(
      this.#db,
      channelId,
      this.#schedules.now(),
      { coverage, afterRevisionRead: this.#afterRevisionRead },
      read,
    );
  }
}

/**
 * Returns a settled snapshot's kraziBrain value, or the failure that ended
 * it; every other snapshot outcome is already a playout failure.
 */
function unwrapSnapshot<T>(
  snapshot: Exclude<PlayoutSnapshot<T>, { kind: "coverage_needed" }>,
): T | PlayoutFailure {
  return snapshot.kind === "ok" ? snapshot.value : snapshot;
}
