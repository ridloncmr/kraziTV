import type { ChannelState, PlayoutItem } from "@krazitv/krazi-brain";
import type { BroadcastProfile } from "@krazitv/signal";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../database/schema/database-schema.js";

/**
 * The playable items overlapping one window, all read at `scheduleRevision`.
 * `kind` tells it apart from a playout failure.
 */
export interface PlayoutTimeline {
  kind: "timeline";
  channelId: string;
  scheduleRevision: number;
  items: PlayoutItem[];
}

/**
 * What a channel transmits at one instant, with the output settings a session
 * starting then airs it with, both from one snapshot. The profile stays
 * beside the channel state because kraziBrain never sees one. `kind` tells it
 * apart from a playout failure.
 */
export interface CurrentBroadcast {
  kind: "broadcast";
  state: ChannelState;
  broadcastProfile: BroadcastProfile;
}

/** How far a snapshot requires the channel's schedule coverage to reach. */
export type CoverageRequirement =
  /** A full horizon past the effective current time, or `through` when later. */
  | {
      kind: "horizon";
      through?: number | undefined;
      /**
       * Whether what is stored already decides the answer, whatever an
       * extension adds. Coverage that has not lapsed may then fall short.
       */
      isStored?:
        ((trx: Kysely<DatabaseSchema>) => Promise<boolean>) | undefined;
    }
  /** An exact target from an earlier snapshot, so a retry never recomputes it. */
  | { kind: "target"; target: number }
  /** Serve whatever entries exist. */
  | { kind: "none" };

export interface PlayoutSnapshotOptions {
  coverage: CoverageRequirement;
  /**
   * Runs inside the snapshot right after the revision read, so a test can
   * pause the reader once its SQLite read snapshot is fixed.
   */
  afterRevisionRead?: (() => void | Promise<void>) | undefined;
}

/**
 * Reads the snapshot's playout rows through its transaction, given the
 * revision they belong to and the schedule anchor planned off-air time with no
 * earlier program starts at (ADR 0024).
 */
export type PlayoutSnapshotRead<T> = (
  trx: Kysely<DatabaseSchema>,
  scheduleRevision: number,
  anchorTime: number,
) => Promise<T>;

/**
 * What one snapshot found. `coverage_needed` carries the target a coverage
 * write must reach before a retry; nothing is ever written inside a snapshot.
 * `fallsShort` says an answer was served before its horizon was covered.
 */
export type PlayoutSnapshot<T> =
  | { kind: "not_found" }
  | { kind: "disabled" }
  | { kind: "coverage_needed"; target: number }
  | { kind: "through_out_of_range"; latestThrough: number }
  | { kind: "ok"; scheduleRevision: number; fallsShort: boolean; value: T };

/**
 * Why a playout read returned no kraziBrain value. `unavailable` means
 * coverage was still short after the one retry, because another writer won
 * the race; the caller may retry.
 */
export type PlayoutFailure =
  | { kind: "not_found" }
  | { kind: "disabled" }
  | { kind: "through_out_of_range"; latestThrough: number }
  | { kind: "unavailable" };
