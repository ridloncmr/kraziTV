import type {
  PlayoutEntry,
  PlayoutItem,
  PlayoutMedia,
  ProgramPlayoutItem,
} from "./contracts.js";
import { cutAtReservations } from "./cuts.js";
import { findOffAirAt, type OffAirInputs, walkCoverage } from "./off-air.js";

type PlayableFacts = {
  status: "available";
  durationMs: number;
  hasAudio: boolean;
};

/**
 * Media is playable when it is available, has a positive integer duration,
 * and has a known audio fact packaging needs. It shares the schedulable
 * integer check but has no duration floor. Exported so the server can
 * refuse to reserve what could never be transmitted.
 */
export function isPlayableMedia<
  Media extends Pick<PlayoutMedia, "status" | "durationMs" | "hasAudio">,
>(media: Media): media is Media & PlayableFacts {
  return (
    media.status === "available" &&
    Number.isSafeInteger(media.durationMs) &&
    (media.durationMs ?? 0) > 0 &&
    media.hasAudio !== null
  );
}

/**
 * Derives the program playout item for one schedule entry, or null when its
 * media is not playable, because only playable entries become playout items.
 */
export function toPlayoutItem(
  entry: PlayoutEntry,
  channelId: string,
  scheduleRevision: number,
): ProgramPlayoutItem | null {
  const { media } = entry;
  if (!isPlayableMedia(media)) {
    return null;
  }
  return {
    type: "program",
    channelId,
    scheduleRevision,
    scheduleEntryId: entry.id,
    mediaItemId: entry.mediaItemId,
    mediaPath: media.path,
    hasAudio: media.hasAudio,
    // Unlike audio, an unknown video fact never blocks playout: media
    // cataloged before video detection keeps its video until a rescan.
    hasVideo: media.hasVideo ?? true,
    sourceFacts: media.sourceFacts,
    sourceHints: media.sourceHints,
    title: entry.title,
    startsAt: entry.startsAt,
    endsAt: entry.endsAt,
    durationMs: media.durationMs,
    startOffsetMs: 0,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

/**
 * Returns the playable item starting exactly at `at`, a program or planned
 * off-air time, or null, because only an item airing exactly when the previous
 * one ends follows it.
 */
export function itemStartingAt(
  at: number,
  entries: readonly PlayoutEntry[],
  offAir: OffAirInputs,
): PlayoutItem | null {
  const next = entries.find((entry) => entry.startsAt === at);
  if (next !== undefined) {
    return toPlayoutItem(next, offAir.channelId, offAir.scheduleRevision);
  }
  const planned = findOffAirAt(at, entries, offAir);
  return planned?.startsAt === at ? planned : null;
}

/**
 * Lists everything a channel transmits overlapping `window`, in order:
 * programs for playable entries and planned off-air time between them (ADR
 * 0024). Unplayable entries and unexplained gaps are omitted rather than
 * replaced, because the playout timeline never invents programming the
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
  return walkCoverage(window, cut, offAir).flatMap((step): PlayoutItem[] => {
    if ("offAir" in step) return [step.offAir];
    const item = toPlayoutItem(
      step.entry,
      offAir.channelId,
      offAir.scheduleRevision,
    );
    return item === null ? [] : [item];
  });
}
