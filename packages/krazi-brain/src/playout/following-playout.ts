import type {
  FollowingPlayout,
  PlayoutCursor,
  PlayoutEntry,
  PlayoutItem,
} from "./contracts.js";
import { cutAtReservations } from "./cuts.js";
import { expandEntry } from "./expand-entry.js";
import { findOffAirAt, type OffAirInputs } from "./off-air.js";
import { itemStartingAt } from "./playout-item.js";

/**
 * Rejects a following count that is not a positive integer as a programming
 * error. Exported so callers can reject one before any query or coverage
 * write, and so SQLite never reads a negative LIMIT as no limit at all.
 */
export function assertFollowingCount(count: number): void {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`following count must be a positive integer: ${count}`);
  }
}

/**
 * Selects up to `count` items airing back to back after the cursor, programs,
 * clips, and planned off-air time alike, stopping at the first gap or entry
 * that airs nothing, because a worker can only transition into an item that
 * starts exactly when the previous one ends. Contiguity is judged by time,
 * never by sequence numbers, which regeneration never reuses.
 *
 * A program cursor is stale when its entry is gone or has no item at its
 * position, as after a cut (ADR 0025); an off-air cursor when no off-air time
 * ends at its instant any more (ADR 0024). `entries` must be in start order and
 * hold the cursor's entry, or the program before an off-air interval cursor, and
 * the entries after it. They are read with their cuts.
 */
export function selectFollowingPlayout({
  cursor,
  entries: stored,
  count,
  ...offAir
}: OffAirInputs & {
  cursor: PlayoutCursor;
  entries: readonly PlayoutEntry[];
  count: number;
}): FollowingPlayout {
  assertFollowingCount(count);
  const entries = cutAtReservations(stored, offAir.reservations);
  const base = {
    channelId: offAir.channelId,
    scheduleRevision: offAir.scheduleRevision,
  };
  const from = cursorEnd(cursor, entries, offAir);
  if (from === undefined) {
    return { ...base, status: "stale_entry", items: [] };
  }

  const items: PlayoutItem[] = [];
  let endsAt = from;
  while (items.length < count) {
    const item = itemStartingAt(endsAt, entries, offAir);
    if (item === null) break;
    items.push(item);
    endsAt = item.endsAt;
  }
  return { ...base, status: "selected", items };
}

/** Returns where the cursor's item ends, or undefined when it is stale. */
function cursorEnd(
  cursor: PlayoutCursor,
  entries: readonly PlayoutEntry[],
  offAir: OffAirInputs,
): number | undefined {
  if (cursor.kind === "program") {
    const entry = entries.find(({ id }) => id === cursor.scheduleEntryId);
    // An entry with no breaks keeps its one position when its media stops being
    // playable, so whoever is still airing it can continue.
    if (entry?.breaks.length === 0 && cursor.position === 0) {
      return entry.endsAt;
    }
    return (
      entry &&
      expandEntry(entry, offAir.channelId, offAir.scheduleRevision)[
        cursor.position
      ]?.endsAt
    );
  }
  // An off-air interval is at least a millisecond long, so its last instant
  // names it.
  const airing = findOffAirAt(cursor.endsAt - 1, entries, offAir);
  return airing?.endsAt === cursor.endsAt ? cursor.endsAt : undefined;
}
