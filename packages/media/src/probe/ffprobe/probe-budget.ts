import type { StopReason } from "../../child-process/run-child-process.js";

/**
 * Runs one probe under one stop, which the caller's `signal` or the end of
 * `timeoutMs` aborts with its reason, so both reach whichever step is running.
 * `signal` must not have aborted already.
 */
export async function withinProbeBudget<T>(
  timeoutMs: number,
  signal: AbortSignal | undefined,
  probe: (stop: AbortController) => Promise<T>,
): Promise<T> {
  const stop = new AbortController();
  const onAbort = (): void => stop.abort("cancelled" satisfies StopReason);
  signal?.addEventListener("abort", onAbort, { once: true });
  const timeoutTimer = setTimeout(
    () => stop.abort("timed_out" satisfies StopReason),
    timeoutMs,
  );
  try {
    return await probe(stop);
  } finally {
    clearTimeout(timeoutTimer);
    signal?.removeEventListener("abort", onAbort);
  }
}
