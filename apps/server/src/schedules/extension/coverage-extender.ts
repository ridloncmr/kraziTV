import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";

import { PREPARE_LEAD_MS } from "../../channels/runtime/prepare-lead.js";
import { RECOVERY_TIMEOUT_MS } from "../../channels/runtime/recovery-timeout.js";
import type { ScheduleLog } from "../contracts.js";
import type { ScheduleService } from "../schedule-service.js";

/**
 * How long an extension waits after a lookup: the longest a worker may take
 * from selecting an item to committing it. An extension advances the schedule
 * revision, so one in between would make the worker prepare the item again,
 * after the boundary.
 */
export const EXTENSION_DELAY_MS = PREPARE_LEAD_MS + RECOVERY_TIMEOUT_MS;

// A channel of very short items is looked up again before each wait is over.
// After this long a lookup extends first, so its coverage cannot run out.
const LONGEST_EXTENSION_DELAY_MS = 60_000;

interface WaitingChannel {
  log: ScheduleLog;
  dueAt: number;
  /** From when a lookup no longer puts it off. */
  overdueAt: number;
}

/**
 * Extends the schedules that lookups answered from what was stored, once the
 * lookups are over. Holds at most one waiting extension per channel and runs
 * them one at a time, since each holds the server's one database connection and
 * other channels' lookups must get in between. Nothing waiting outlives the
 * server: startup ensures every channel's coverage.
 */
export class CoverageExtender {
  readonly #waiting = new Map<string, WaitingChannel>();
  #timer: ScheduledTask | undefined;
  /** The running pass, for shutdown to wait on. */
  #pass: Promise<void> | undefined;
  #closed = false;

  // Measures its waits on the schedule clock, as every schedule write does.
  constructor(
    private readonly schedules: Pick<ScheduleService, "ensureCoverage" | "now">,
    private readonly timers: TimerScheduler,
  ) {}

  /** Extends the channel's coverage later, unless that is already waiting. */
  extendLater(channelId: string, log: ScheduleLog): void {
    if (this.#closed || this.#waiting.has(channelId)) return;
    const now = this.schedules.now();
    this.#waiting.set(channelId, {
      log,
      dueAt: now + EXTENSION_DELAY_MS,
      overdueAt: now + LONGEST_EXTENSION_DELAY_MS,
    });
    this.#arm();
  }

  /**
   * Starts a waiting extension's delay over for a worker's lookup, and returns
   * whether it could. When it has waited too long already, it is dropped and
   * the lookup must extend first. Called before the lookup, not after it, so
   * none can start while the lookup waits for the connection.
   */
  postpone(channelId: string): boolean {
    const waiting = this.#waiting.get(channelId);
    if (waiting === undefined) return true;
    const now = this.schedules.now();
    if (now >= waiting.overdueAt) {
      this.#waiting.delete(channelId);
      return false;
    }
    waiting.dueAt = now + EXTENSION_DELAY_MS;
    return true;
  }

  /**
   * Drops what waits and lets a running extension finish, so the database can
   * close afterwards.
   */
  async shutdown(): Promise<void> {
    this.#closed = true;
    this.#timer?.cancel();
    this.#waiting.clear();
    await this.#pass;
  }

  /**
   * Sets the one timer for the earliest extension. One added or postponed later
   * is never due before it, so an armed timer is never too late.
   */
  #arm(): void {
    if (this.#closed || this.#waiting.size === 0) return;
    if (this.#timer?.active === true || this.#pass !== undefined) return;
    const dueAt = Math.min(
      ...[...this.#waiting.values()].map((waiting) => waiting.dueAt),
    );
    this.#timer = this.timers.setTimeout(
      () => {
        this.#pass = this.#extendDue().finally(() => {
          this.#pass = undefined;
          this.#arm();
        });
      },
      Math.max(0, dueAt - this.schedules.now()),
    );
  }

  /**
   * Extends every channel that is due, looking again before each, because a
   * lookup during the one before may have postponed it. A failure is logged,
   * not thrown: the channel's next lookup asks again.
   */
  async #extendDue(): Promise<void> {
    for (;;) {
      const now = this.schedules.now();
      const due = [...this.#waiting].find(([, { dueAt }]) => dueAt <= now);
      if (due === undefined) return;
      const [channelId, { log }] = due;
      this.#waiting.delete(channelId);
      try {
        await this.schedules.ensureCoverage(channelId, log);
      } catch (err) {
        log.warn({ channelId, err }, "Extending the schedule failed");
      }
      // Lets lookups that came due meanwhile take the connection first.
      await yieldToEventLoop();
    }
  }
}
