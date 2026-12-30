import type {
  TransitionCandidate,
  TransitionCoordinator,
} from "../channel-worker/contracts.js";
import type { ChannelId, ScheduleEntryId } from "../playout/contracts.js";
import type { Clock, TimestampMs } from "../runtime/clock.js";

/**
 * One persisted program, or one derived off-air interval, as revalidation sees
 * it.
 */
export type CoordinatedScheduleEntry =
  | {
      kind: "program";
      scheduleEntryId: ScheduleEntryId;
      startsAt: TimestampMs;
      endsAt: TimestampMs;
    }
  | { kind: "off_air"; startsAt: TimestampMs; endsAt: TimestampMs };

/** Mirrors the persistence adapter's observable revalidation without SQLite. */
export class InMemoryTransitionCoordinator implements TransitionCoordinator {
  readonly calls: Array<{ candidate: TransitionCandidate; atMs: TimestampMs }> =
    [];
  private readonly schedules = new Map<
    ChannelId,
    readonly CoordinatedScheduleEntry[]
  >();

  /** Uses the injected clock as the coordinator's boundary time source. */
  constructor(private readonly clock: Clock) {}

  /** Replaces the persisted schedule snapshot, as a regeneration commit would. */
  setSchedule(
    channelId: ChannelId,
    entries: readonly CoordinatedScheduleEntry[],
  ): void {
    this.schedules.set(channelId, entries);
  }

  /**
   * Commits only a candidate that covers boundary time and ends where it was
   * prepared to: a program by its entry, an off-air interval by its end.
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
        (entry) =>
          entry.startsAt <= boundaryTime && boundaryTime < entry.endsAt,
      );
    const { cursor, endsAt } = candidate;
    const matches =
      covering?.endsAt === endsAt &&
      (cursor.kind === "program"
        ? covering.kind === "program" &&
          covering.scheduleEntryId === cursor.scheduleEntryId
        : covering.kind === "off_air");
    if (!matches) return "stale";
    commit();
    return "committed";
  }
}
