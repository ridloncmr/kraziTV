import { BreakDetectionError } from "@krazitv/media";
import type { TimerScheduler } from "@krazitv/signal";

import { LONGEST_TIMER_MS } from "../../runtime/longest-timer.js";
import { TOO_LONG_REASON } from "./failure-reasons.js";

/**
 * What a check may take beyond the file's own length. A check takes a small
 * part of that length on an idle machine, but it leaves the drive to everything
 * else, so a backup or a copy that never stops reading all but halts it. That
 * is no fault of the file, and this outlasts most of them. The price is that a
 * check that hangs keeps its place this long.
 */
const SPARE_MS = 6 * 60 * 60_000;
/** Covers both of the grace periods a stopped FFmpeg gets before it is killed. */
const STOP_GRACE_MS = 15_000;

/** What one run of FFmpeg or ffprobe gave, or why it gave nothing. */
type RunResult<T> = { value: T } | { error: unknown };

/** The time one file's check has left for everything it runs. */
interface CheckTimeLimit {
  /**
   * Runs FFmpeg or ffprobe under the limit; never rejects. `work` gets the
   * controller that stops it, may abort that itself, and then resolves with
   * undefined. One that ignores its stop is left behind: a process reading a
   * dead drive cannot even be killed.
   */
  run<T>(
    work: (stop: AbortController) => Promise<T | undefined>,
  ): Promise<RunResult<T>>;
  /** Ends the limit; call it once nothing more will run. */
  cancel(): void;
}

/** Starts the time one check may take, which `calledOff` ends early. */
export function startCheckTimeLimit(
  fileDurationMs: number,
  calledOff: AbortSignal,
  timers: TimerScheduler,
): CheckTimeLimit {
  const stop = new AbortController();
  let isOver = false;
  const timer = timers.setTimeout(
    () => {
      isOver = true;
      stop.abort();
    },
    // Only a file whose length is wrong reaches the longest one.
    Math.min(fileDurationMs + SPARE_MS, LONGEST_TIMER_MS),
  );
  const onCalledOff = (): void => stop.abort();
  calledOff.addEventListener("abort", onCalledOff, { once: true });
  if (calledOff.aborted) onCalledOff();

  return {
    /** Turns a stop into words for the owner, whatever it made `work` reject with. */
    async run(work) {
      try {
        const value = await untilStopped(work(stop), stop.signal, timers);
        if (value !== undefined) return { value };
      } catch (error) {
        if (!isOver) return { error };
      }
      return {
        error: new BreakDetectionError(
          isOver ? TOO_LONG_REASON : "The check was cut short",
        ),
      };
    },
    /** Lets go of `calledOff` too, which outlives this limit. */
    cancel() {
      timer.cancel();
      calledOff.removeEventListener("abort", onCalledOff);
    },
  };
}

/** Settles as `work` does, or with undefined a grace period after a stop. */
async function untilStopped<T>(
  work: Promise<T | undefined>,
  signal: AbortSignal,
  timers: TimerScheduler,
): Promise<T | undefined> {
  const { promise: leftBehind, resolve } = Promise.withResolvers<undefined>();
  let grace: { cancel(): void } | undefined;
  const onStop = (): void => {
    grace = timers.setTimeout(() => resolve(undefined), STOP_GRACE_MS);
  };
  signal.addEventListener("abort", onStop, { once: true });
  if (signal.aborted) onStop();
  try {
    return await Promise.race([work, leftBehind]);
  } finally {
    grace?.cancel();
    signal.removeEventListener("abort", onStop);
  }
}
