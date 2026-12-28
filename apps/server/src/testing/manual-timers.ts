// Test-only TimerScheduler; production code must never import this module.
import type { ScheduledTask, TimerScheduler } from "@krazitv/signal";

/**
 * Records every timer and runs one only when the test says so, so a suite can
 * step through delays of hours. Pair it with `manualClock`, which it never moves.
 */
export class ManualTimers implements TimerScheduler {
  readonly #pending = new Set<{ delayMs: number; callback: () => void }>();

  /** The delay of every timer neither fired nor cancelled, oldest first. */
  get delays(): number[] {
    return [...this.#pending].map((timer) => timer.delayMs);
  }

  /** Records a timer; like a native one, it is inactive once fired or cancelled. */
  setTimeout(callback: () => void, delayMs: number): ScheduledTask {
    const pending = this.#pending;
    const timer = { delayMs, callback };
    pending.add(timer);
    return {
      get active() {
        return pending.has(timer);
      },
      cancel: () => void pending.delete(timer),
    };
  }

  /** Runs the oldest pending timer of exactly this delay, or fails the test. */
  fire(delayMs: number): void {
    const timer = [...this.#pending].find((each) => each.delayMs === delayMs);
    if (timer === undefined) {
      throw new Error(
        `No ${delayMs} ms timer; pending: ${this.delays.join(", ")}`,
      );
    }
    this.#pending.delete(timer);
    timer.callback();
  }
}
