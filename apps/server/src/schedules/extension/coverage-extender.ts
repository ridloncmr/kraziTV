import { setImmediate as yieldToEventLoop } from "node:timers/promises";

import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";

import { PREPARE_LEAD_MS } from "../../channels/runtime/prepare-lead.js";
import { RECOVERY_TIMEOUT_MS } from "../../channels/runtime/recovery-timeout.js";
import type { ScheduleLog } from "../contracts.js";
import type { ScheduleService } from "../schedule-service.js";

/**
 * How long an extension waits after a lookup: the longest a worker may take
 * from selecting an item to committing it. An extension holds the server's one
 * database connection, so one in between would hold up the commit.
 */
export const EXTENSION_DELAY_MS = PREPARE_LEAD_MS + RECOVERY_TIMEOUT_MS;

// A channel of very short items is looked up again before each wait is over.
// This long after the first lookup that put an extension off, not counting its
// wait for its turn, one extends first, so its coverage cannot run out.
const LONGEST_EXTENSION_DELAY_MS = 60_000;

interface WaitingChannel {
  log: ScheduleLog;
  dueAt: number;
  /** When a lookup first put it off, moved on by the time it then queued. */
  postponedAt?: number;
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
    const dueAt = this.schedules.now() + EXTENSION_DELAY_MS;
    this.#waiting.set(channelId, { log, dueAt });
    this.#arm();
  }

  /**
   * Starts a waiting extension's delay over for a worker's lookup, and returns
   * whether it could. When lookups have put it off for too long already, it is
   * dropped and this one must extend first. Called before the lookup, not after
   * it, so none can start while the lookup waits for the connection.
   */
  postpone(channelId: string): boolean {
    const waiting = this.#waiting.get(channelId);
    if (waiting === undefined) return true;
    const now = this.schedules.now();
    // Overdue, it has been waiting for its turn, which no lookup caused.
    const queuedFor = Math.max(0, now - waiting.dueAt);
    waiting.postponedAt =
      waiting.postponedAt === undefined ? now : waiting.postponedAt + queuedFor;
    // Either way: a clock set back must not put it off for longer.
    if (Math.abs(now - waiting.postponedAt) >= LONGEST_EXTENSION_DELAY_MS) {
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
   * Sets the one timer for the earliest extension, never for longer than one
   * delay, so a clock set back holds nothing up. While the clock runs forward,
   * one added or postponed later is never due before it.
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
      Math.min(EXTENSION_DELAY_MS, Math.max(0, dueAt - this.schedules.now())),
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
      const due = [...this.#waiting].find(([, { dueAt }]) => isDue(dueAt, now));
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

/**
 * Whether an extension's wait is over. One further away than a whole delay was
 * set before the clock went back, and has waited since.
 */
function isDue(dueAt: number, now: number): boolean {
  return dueAt <= now || dueAt - now > EXTENSION_DELAY_MS;
}
