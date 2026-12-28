import { mediaDriveCalls } from "./drive-call-limit.js";

/**
 * Makes one file call through the shared limit for somebody who is waiting on
 * screen. Rejects with a `TimeoutError` after `ms`, whether the call never got
 * a place or its drive never answered. A call left behind keeps its place until
 * the drive answers; one still waiting for a place is never made.
 */
export async function answerWithin<T>(
  call: () => Promise<T>,
  ms: number,
): Promise<T> {
  // Not the limit's `maxWaitMs`: that would also send waiting probes away.
  const signal = AbortSignal.timeout(ms);
  const late = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason as Error), {
      once: true,
    });
  });
  return Promise.race([mediaDriveCalls.run(call, { signal }), late]);
}
