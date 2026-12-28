/**
 * Settles as `work` does, or rejects once the signal aborts. Listing a dead
 * network drive never settles, so aborting it is not enough to stop waiting.
 */
export function unlessAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) => {
      const stopWaiting = () => reject(signal.reason as Error);
      // An already aborted signal fires no event.
      if (signal.aborted) stopWaiting();
      signal.addEventListener("abort", stopWaiting, { once: true });
    }),
  ]);
}
