// Test-only prepared items for the transition coordinator; production code must never import this module.
import type { SelectedPlayoutItem, TransitionCandidate } from "@krazitv/signal";
import type { Selectable } from "kysely";

import type { ScheduleEntryTable } from "../database/schema/schedule-entry-table.js";

/** A program, segment, or clip the signal port selected, as a worker prepares it. */
export function itemCandidate(
  item: SelectedPlayoutItem | undefined,
): TransitionCandidate {
  if (item?.kind !== "program") throw new Error("no program or clip selected");
  const { channelId, scheduleEntryId, position, startsAt, endsAt } = item;
  return {
    channelId,
    cursor: { kind: "program", scheduleEntryId, position },
    startsAt,
    endsAt,
    content: {
      mediaItemId: item.mediaItemId,
      startOffsetMs: item.startOffsetMs,
    },
  };
}

/** The whole of a stored entry with no breaks, as a worker prepares it. */
export function entryCandidate(
  entry: Selectable<ScheduleEntryTable> | undefined,
): TransitionCandidate {
  if (entry === undefined) throw new Error("no entry to prepare");
  return {
    channelId: entry.channel_id,
    cursor: { kind: "program", scheduleEntryId: entry.id, position: 0 },
    startsAt: entry.starts_at,
    endsAt: entry.ends_at,
    content: { mediaItemId: entry.media_item_id, startOffsetMs: 0 },
  };
}

/** Planned off-air time between two instants, as a worker prepares it. */
export function offAirCandidate(
  channelId: string,
  startsAt: number,
  endsAt: number,
): TransitionCandidate {
  return {
    channelId,
    cursor: { kind: "off_air", endsAt },
    startsAt,
    endsAt,
    content: null,
  };
}
