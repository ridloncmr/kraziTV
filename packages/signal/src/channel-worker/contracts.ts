import type { ChannelBroadcastSubscription } from "../channel-broadcast/channel-broadcast-subscription.js";
import type {
  ChannelId,
  MediaItemId,
  PlayoutCursor,
} from "../playout/contracts.js";
import type { DurationMs, TimestampMs } from "../runtime/clock.js";
import type { RunningBroadcast } from "../signal-packager/contracts.js";

/**
 * What tells one item from another. A cursor alone does not: a schedule entry
 * may keep its ID when only its clips change, so its position can come to name
 * another item (ADR 0025).
 */
export type AiringItem = {
  cursor: PlayoutCursor;
  startsAt: TimestampMs;
  endsAt: TimestampMs;
  /**
   * The file and where in it the item starts, never where a viewer joined it.
   * Null for off-air time.
   */
  content: { mediaItemId: MediaItemId; startOffsetMs: DurationMs } | null;
};

/** The dependency call a transition was waiting on; named in deadline failures. */
export type TransitionStep =
  | "following_lookup"
  | "current_lookup"
  | "prepare"
  | "commit"
  | "discard"
  | "recovery";

export type ChannelAuthorizationResult =
  | { status: "enabled"; channelId: ChannelId }
  | { status: "disabled"; channelId: ChannelId }
  | { status: "not_found"; channelId: ChannelId };

export interface ChannelAuthorization {
  getChannelAuthorization(
    channelId: ChannelId,
  ): Promise<ChannelAuthorizationResult>;
}

/**
 * A prepared item the coordinator must find airing at its boundary with the same
 * content, start, and end. Off-air time is compared by its end alone, because a
 * purge may move its start.
 */
export type TransitionCandidate = AiringItem & { channelId: ChannelId };

export interface TransitionCoordinator {
  commitPreparedTransition(
    candidate: TransitionCandidate,
    commit: () => void,
  ): Promise<"committed" | "stale">;
}

export interface ManagedChannelWorker {
  readonly channelId: ChannelId;
  readonly completion: Promise<void>;
  /** Creates a viewer only while this worker remains joinable. */
  trySubscribe(): ChannelBroadcastSubscription | undefined;
  /** Re-reads the airing item's end, which a cut may have moved earlier. */
  scheduleChanged(): void;
  /** What this worker's session is sending now. */
  describe(): RunningBroadcast;
  /** Settles all runtime resources owned by this worker. */
  stop(): Promise<void>;
}

export interface ChannelWorkerFactory<TWorker extends ManagedChannelWorker> {
  /** Starts one privately held worker for later manager publication. */
  create(channelId: ChannelId, signal: AbortSignal): Promise<TWorker>;
}
