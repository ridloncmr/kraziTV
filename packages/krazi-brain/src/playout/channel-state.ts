import type {
  ChannelState,
  OffAirPlayoutItem,
  PlayoutEntry,
  PlayoutItem,
} from "./contracts.js";
import { cutAtReservations } from "./cuts.js";
import { expandEntry, findCovering, listEntryItems } from "./expand-entry.js";
import { findOffAirAt, type OffAirInputs } from "./off-air.js";
import { itemStartingAt } from "./playout-item.js";

/**
 * What holds the airtime at one instant: a program with its breaks, or planned
 * off-air time.
 */
export type AiringSpan =
  | {
      kind: "program";
      scheduleEntryId: string;
      startsAt: number;
      endsAt: number;
    }
  | { kind: "off_air"; startsAt: number; endsAt: number };

/**
 * Finds what holds the airtime at `at`, with its cut (ADR 0015): the program
 * whose entry covers it, playable or not, because an unplayable entry still
 * owns its airtime, or planned off-air time. The span is the whole entry, a
 * break included, so an airing show keeps its remaining breaks. Undefined in an
 * unexplained gap. The regeneration boundary reads this, so it never mistakes a
 * cut entry's stored end for its airtime.
 *
 * `entries` must be in start order and hold the entry covering `at`, or
 * else the last one before it, and the entries starting after it up to the
 * next program.
 */
export function findAiringAt({
  at,
  entries,
  ...offAir
}: OffAirInputs & {
  at: number;
  entries: readonly PlayoutEntry[];
}): AiringSpan | undefined {
  const airing = findAiring(
    at,
    cutAtReservations(entries, offAir.reservations),
    offAir,
  );
  if (airing === undefined) return undefined;
  if ("type" in airing) {
    return {
      kind: "off_air",
      startsAt: airing.startsAt,
      endsAt: airing.endsAt,
    };
  }
  return {
    kind: "program",
    scheduleEntryId: airing.id,
    startsAt: airing.startsAt,
    endsAt: airing.endsAt,
  };
}

/**
 * Finds the one item airing at `at`, with its cut: what transition revalidation
 * compares a prepared item with. Unlike channel state it still names the program
 * of an entry with no breaks whose media stopped being playable after it was
 * prepared, because its FFmpeg process may have opened the file already.
 *
 * `entries` are as `findAiringAt` takes them.
 */
export function findPlayoutItemAt({
  at,
  entries,
  ...offAir
}: OffAirInputs & {
  at: number;
  entries: readonly PlayoutEntry[];
}): PlayoutItem | undefined {
  const airing = findAiring(
    at,
    cutAtReservations(entries, offAir.reservations),
    offAir,
  );
  if (airing === undefined || "type" in airing) return airing;
  return findCovering(
    at,
    listEntryItems(airing, offAir.channelId, offAir.scheduleRevision),
  );
}

/**
 * Derives what a channel transmits at `evaluatedAt` and the offset a viewer
 * joins at: the program or clip airing, or planned off-air time, which reports
 * itself current like a program (ADR 0024). Beside a clip it names the program
 * the clip belongs to, and what follows that program. Never substitutes another
 * program for unplayable media, because that would disagree with the published
 * schedule; time neither covers is a schedule gap.
 *
 * `entries` must be in start order and hold the entry covering
 * `evaluatedAt`, or else the last one before it, and the entries starting
 * after it up to the next program. They are read with their cuts.
 */
export function deriveChannelState({
  evaluatedAt,
  entries: stored,
  ...offAir
}: OffAirInputs & {
  evaluatedAt: number;
  entries: readonly PlayoutEntry[];
}): ChannelState {
  const entries = cutAtReservations(stored, offAir.reservations);
  const { channelId, scheduleRevision } = offAir;
  const base = { channelId, scheduleRevision, evaluatedAt };
  const airing = findAiring(evaluatedAt, entries, offAir);
  if (airing === undefined) {
    return {
      ...base,
      kind: "no_current",
      currentItem: null,
      nextItem: null,
      reason: "schedule_gap",
    };
  }
  const following = itemStartingAt(airing.endsAt, entries, offAir);
  const nextProgram =
    following === null || following.type === "off_air"
      ? following
      : {
          type: "program" as const,
          scheduleEntryId: following.scheduleEntryId,
          title: following.title,
          startsAt: following.startsAt,
        };
  if ("type" in airing) {
    return {
      ...base,
      kind: "current",
      currentItem: { ...airing, offsetMs: evaluatedAt - airing.startsAt },
      nextItem: following,
      program: null,
      nextProgram,
    };
  }

  const mediaUnavailable: ChannelState = {
    ...base,
    kind: "no_current",
    currentItem: null,
    nextItem: null,
    reason: "media_unavailable",
    scheduleEntryId: airing.id,
  };
  const items = expandEntry(airing, channelId, scheduleRevision);
  const item = findCovering(evaluatedAt, items);
  if (!item) {
    return mediaUnavailable;
  }
  // The offset is never clamped; with no breaks, media re-probed shorter than
  // its airtime leaves nothing to play once the offset reaches its duration.
  const offsetMs = evaluatedAt - item.startsAt + item.startOffsetMs;
  if (offsetMs >= item.durationMs) {
    return mediaUnavailable;
  }
  return {
    ...base,
    kind: "current",
    currentItem: { ...item, offsetMs },
    nextItem: itemStartingAt(item.endsAt, entries, offAir),
    program: {
      title: airing.title,
      startsAt: airing.startsAt,
      endsAt: airing.endsAt,
      returnsAt:
        item.type === "clip"
          ? (items.find(
              ({ type, startsAt }) =>
                type === "program" && startsAt > evaluatedAt,
            )?.startsAt ?? null)
          : null,
    },
    nextProgram,
  };
}

/**
 * Returns the cut entry covering `at`, else the planned off-air interval airing
 * then: the one lookup both channel state and airing spans share.
 */
function findAiring(
  at: number,
  entries: readonly PlayoutEntry[],
  offAir: OffAirInputs,
): PlayoutEntry | OffAirPlayoutItem | undefined {
  return findCovering(at, entries) ?? findOffAirAt(at, entries, offAir);
}
