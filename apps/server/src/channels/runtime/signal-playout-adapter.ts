import type {
  ChannelAuthorization,
  ChannelAuthorizationResult,
  CurrentPlayoutResult,
  FollowingPlayoutResult,
  PlayoutCursor,
  PlayoutProvider,
} from "@krazitv/signal";

import type { PlayoutService } from "../../playout/playout-service.js";
import type { ScheduleLog } from "../../schedules/contracts.js";
import type { ChannelRepository } from "../repository/channel-repository.js";
import {
  playoutFailureError,
  toCurrentPlayoutResult,
  toFollowingPlayoutResult,
} from "./signal-playout-mapping.js";

/**
 * Serves channel stream workers from kraziBrain's playout reads. It binds the
 * server logger because the signal ports take none, and keeps database shapes
 * out of `@krazitv/signal`.
 */
export class SignalPlayoutAdapter
  implements PlayoutProvider, ChannelAuthorization
{
  readonly #playout: PlayoutService;
  readonly #channels: Pick<ChannelRepository, "findById">;
  readonly #log: ScheduleLog;
  readonly #programmingTimezone: string;

  // The log is fixed here because worker calls carry no request logger; the
  // timezone words the off-air resume time.
  constructor(
    playout: PlayoutService,
    channels: Pick<ChannelRepository, "findById">,
    log: ScheduleLog,
    programmingTimezone: string,
  ) {
    this.#playout = playout;
    this.#channels = channels;
    this.#log = log;
    this.#programmingTimezone = programmingTimezone;
  }

  /** Reports whether a worker may start for the channel; never throws for state. */
  async getChannelAuthorization(
    channelId: string,
  ): Promise<ChannelAuthorizationResult> {
    const channel = await this.#channels.findById(channelId);
    if (channel === undefined) return { status: "not_found", channelId };
    return { status: channel.enabled ? "enabled" : "disabled", channelId };
  }

  /** Answers what airs at `atMs`; a channel that went away mid-broadcast throws. */
  async getCurrent(
    channelId: string,
    atMs: number,
  ): Promise<CurrentPlayoutResult> {
    const current = await this.#playout.getCurrentBroadcast(
      channelId,
      atMs,
      this.#log,
    );
    if (current.kind !== "broadcast") {
      throw playoutFailureError(current, channelId);
    }
    return toCurrentPlayoutResult(current, this.#programmingTimezone);
  }

  /** Selects up to `count` items after the cursor for preparation. */
  async getFollowing(
    channelId: string,
    after: PlayoutCursor,
    count: number,
  ): Promise<FollowingPlayoutResult> {
    const following = await this.#playout.getFollowing(
      channelId,
      // The signal cursor names no position yet; every entry is one item.
      after.kind === "program" ? { ...after, position: 0 } : after,
      count,
      this.#log,
    );
    if ("kind" in following) throw playoutFailureError(following, channelId);
    return toFollowingPlayoutResult(following, this.#programmingTimezone);
  }
}
