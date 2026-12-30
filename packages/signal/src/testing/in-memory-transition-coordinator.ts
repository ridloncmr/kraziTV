import type {
  TransitionCandidate,
  TransitionCoordinator,
} from "../channel-worker/contracts.js";
import {
  isSameItem,
  toAiringItem,
} from "../channel-worker/playout-projection.js";
import type { ChannelId, SelectedPlayoutItem } from "../playout/contracts.js";
import type { Clock, TimestampMs } from "../runtime/clock.js";

/** Mirrors the persistence adapter's observable revalidation without SQLite. */
export class InMemoryTransitionCoordinator implements TransitionCoordinator {
  readonly calls: Array<{ candidate: TransitionCandidate; atMs: TimestampMs }> =
    [];
  private readonly schedules = new Map<
    ChannelId,
    readonly SelectedPlayoutItem[]
  >();

  /** Uses the injected clock as the coordinator's boundary time source. */
  constructor(private readonly clock: Clock) {}

  /** Replaces the persisted schedule snapshot, as a regeneration commit would. */
  setSchedule(
    channelId: ChannelId,
    items: readonly SelectedPlayoutItem[],
  ): void {
    this.schedules.set(channelId, items);
  }

  /**
   * Commits only a candidate that is the item covering boundary time and ends
   * where it was prepared to.
   */
  async commitPreparedTransition(
    candidate: TransitionCandidate,
    commit: () => void,
  ): Promise<"committed" | "stale"> {
    const boundaryTime = this.clock.now();
    this.calls.push({ candidate, atMs: boundaryTime });
    const covering = this.schedules
      .get(candidate.channelId)
      ?.find(
        (item) => item.startsAt <= boundaryTime && boundaryTime < item.endsAt,
      );
    const matches =
      covering?.endsAt === candidate.endsAt &&
      isSameItem(candidate, toAiringItem(covering));
    if (!matches) return "stale";
    commit();
    return "committed";
  }
}
