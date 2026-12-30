import type { ChannelBroadcastSubscription } from "../channel-broadcast/channel-broadcast-subscription.js";
import type { ChannelId, PlayoutCursor } from "../playout/contracts.js";
import type { TimestampMs } from "../runtime/clock.js";
import type { RunningBroadcast } from "../signal-packager/contracts.js";

/** The item a worker's session is transmitting, and when its boundary falls. */
export type AiringItem = {
  cursor: PlayoutCursor;
  endsAt: TimestampMs;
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

/** A prepared item the coordinator must find still airing at its boundary. */
export type TransitionCandidate = {
  channelId: ChannelId;
  cursor: PlayoutCursor;
  /** The end it was prepared to; an item that ends elsewhere now is stale. */
  endsAt: TimestampMs;
};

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
