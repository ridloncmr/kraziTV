import type { TimeSpan } from "./contracts.js";

/** How long a stretch lasts. */
export function lengthMs({ startMs, endMs }: TimeSpan): number {
  return endMs - startMs;
}

/** How long two stretches last together; zero when they only touch. */
export function overlapMs(a: TimeSpan, b: TimeSpan): number {
  return Math.max(
    0,
    Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs),
  );
}

/** Joins stretches that overlap or touch, in file order, so none is counted twice. */
export function mergeSpans(spans: readonly TimeSpan[]): TimeSpan[] {
  const merged: TimeSpan[] = [];
  for (const { startMs, endMs } of spans.toSorted(
    (a, b) => a.startMs - b.startMs,
  )) {
    const latest = merged.at(-1);
    if (latest !== undefined && startMs <= latest.endMs) {
      latest.endMs = Math.max(latest.endMs, endMs);
    } else {
      merged.push({ startMs, endMs });
    }
  }
  return merged;
}

/** Whether two instants are at most a distance apart. */
export function isWithin(distanceMs: number, a: number, b: number): boolean {
  return Math.abs(a - b) <= distanceMs;
}
