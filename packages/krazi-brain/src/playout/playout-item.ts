import type { PlayoutEntry, PlayoutItem } from "./contracts.js";
import { cutAtReservations } from "./cuts.js";
import { expandEntry, findCovering } from "./expand-entry.js";
import { findOffAirAt, type OffAirInputs, walkCoverage } from "./off-air.js";

/**
 * Returns the item starting exactly at `at`, one of an entry's or planned
 * off-air time, or null, because only an item airing exactly when the previous
 * one ends follows it.
 */
export function itemStartingAt(
  at: number,
  entries: readonly PlayoutEntry[],
  offAir: OffAirInputs,
): PlayoutItem | null {
  const airing = findCovering(at, entries);
  if (airing !== undefined) {
    return (
      expandEntry(airing, offAir.channelId, offAir.scheduleRevision).find(
        (item) => item.startsAt === at,
      ) ?? null
    );
  }
  const planned = findOffAirAt(at, entries, offAir);
  return planned?.startsAt === at ? planned : null;
}

/**
 * Lists everything a channel transmits overlapping `window`, in order: each
 * entry's segments and clips, and planned off-air time between entries (ADR
 * 0024). Entries that expand to nothing and unexplained gaps are omitted rather
 * than replaced, because the playout timeline never invents programming the
 * schedule does not list.
 *
 * `entries` must be in start order and hold every entry overlapping the
 * window, the last one before it, and the first one after it. They are read
 * with their cuts.
 */
export function buildPlayoutTimeline({
  window,
  entries,
  ...offAir
}: OffAirInputs & {
  window: { start: number; end: number };
  entries: readonly PlayoutEntry[];
}): PlayoutItem[] {
  const cut = cutAtReservations(entries, offAir.reservations);
  return walkCoverage(window, cut, offAir).flatMap((step): PlayoutItem[] =>
    "offAir" in step
      ? [step.offAir]
      : // An entry at the window's edge can have items wholly outside it.
        expandEntry(
          step.entry,
          offAir.channelId,
          offAir.scheduleRevision,
        ).filter(
          (item) => item.startsAt < window.end && item.endsAt > window.start,
        ),
  );
}
