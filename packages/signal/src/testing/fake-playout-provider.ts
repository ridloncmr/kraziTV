import type {
  ChannelId,
  CurrentPlayoutResult,
  FollowingPlayoutResult,
  PlayoutCursor,
  PlayoutProvider,
  SelectedPlayoutItem,
} from "../playout/contracts.js";
import { DEFAULT_BROADCAST_PROFILE } from "../krazi-morph/contracts.js";
import {
  isSameCursor,
  toAiringItem,
} from "../channel-worker/playout-projection.js";

/**
 * Answers playout lookups from scripted queues, or from a whole timeline once
 * the queues are empty, and records every call.
 */
export class FakePlayoutProvider implements PlayoutProvider {
  readonly currentCalls: Array<{ channelId: ChannelId; atMs: number }> = [];
  readonly followingCalls: Array<{
    channelId: ChannelId;
    after: PlayoutCursor;
    count: number;
  }> = [];
  private readonly currentResults: Array<
    CurrentPlayoutResult | Promise<CurrentPlayoutResult>
  > = [];
  private readonly followingResults: FollowingPlayoutResult[] = [];
  private timeline: readonly SelectedPlayoutItem[] = [];

  /**
   * Answers what nothing was queued for from these back-to-back items, by the
   * clock and by the cursor as the real provider does, so a worker that asks
   * after the wrong position airs the wrong item. Called again, it replaces
   * them as a regeneration would.
   */
  setTimeline(items: readonly SelectedPlayoutItem[]): void {
    this.timeline = items;
  }

  /**
   * Queues the answer for the next current lookup, in call order. A promise
   * holds that lookup open, so a test can move the clock before it settles.
   */
  enqueueCurrent(
    result: CurrentPlayoutResult | Promise<CurrentPlayoutResult>,
  ): void {
    this.currentResults.push(result);
  }

  /** Queues the answer for the next following lookup, in call order. */
  enqueueFollowing(result: FollowingPlayoutResult): void {
    this.followingResults.push(result);
  }

  /** Throws when nothing was arranged, so an unexpected lookup fails the test loudly. */
  async getCurrent(
    channelId: ChannelId,
    atMs: number,
  ): Promise<CurrentPlayoutResult> {
    this.currentCalls.push({ channelId, atMs });
    const result = this.currentResults.shift();
    if (result) return result;
    const item = this.timeline.find(
      ({ startsAt, endsAt }) => startsAt <= atMs && atMs < endsAt,
    );
    if (!item) throw new Error("No current playout result was arranged");
    return {
      status: "current",
      broadcastProfile: DEFAULT_BROADCAST_PROFILE,
      channelId,
      scheduleRevision: item.scheduleRevision,
      evaluatedAt: atMs,
      mediaOffsetMs:
        atMs -
        item.startsAt +
        (item.kind === "program" ? item.startOffsetMs : 0),
      item,
    };
  }

  /** Throws when nothing was arranged, so an unexpected lookup fails the test loudly. */
  async getFollowing(
    channelId: ChannelId,
    after: PlayoutCursor,
    count: number,
  ): Promise<FollowingPlayoutResult> {
    this.followingCalls.push({ channelId, after, count });
    const result = this.followingResults.shift();
    if (result) return result;
    const [first] = this.timeline;
    if (!first) throw new Error("No following playout result was arranged");
    const base = { channelId, scheduleRevision: first.scheduleRevision };
    const index = this.timeline.findIndex((item) =>
      isSameCursor(toAiringItem(item).cursor, after),
    );
    return index === -1
      ? { ...base, status: "stale_entry", items: [] }
      : {
          ...base,
          status: "selected",
          items: this.timeline.slice(index + 1, index + 1 + count),
        };
  }
}
