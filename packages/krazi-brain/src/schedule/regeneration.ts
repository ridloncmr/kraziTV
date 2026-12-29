import {
  NO_PROGRESS,
  type PlaybackMode,
  type PlaybackProgress,
  type ProgressSource,
  type RestorableEntry,
  type CollectionProgress,
} from "./contracts.js";

/**
 * Returns the instant regeneration rebuilds from: the end of the playout
 * item airing at the effective current time, a program or planned off-air time,
 * so viewers never see it change (ADR 0024), or that time itself when
 * nothing airs.
 */
export function findRegenerationBoundary(
  airingItem: { endsAt: number } | undefined,
  effectiveNow: number,
): number {
  return airingItem?.endsAt ?? effectiveNow;
}

/**
 * Works out where a channel resumes in each collection and mode once
 * regeneration has deleted entries, so what it generates continues where the
 * kept schedule ends. An ordered mode resumes after its latest kept program
 * still in the collection, or from the beginning without one since its last
 * reset. That is worked out for every one of them, also those the deletion
 * took nothing of, because an item can leave a collection or return to it
 * while nothing of the show is ahead. Random names no item: it rewinds to its
 * earliest deleted selection index since its last reset, and is left out when
 * it lost none, which keeps its place.
 */
export function restorePlaybackProgress(
  sources: readonly ProgressSource[],
  deletedEntries: readonly RestorableEntry[],
): CollectionProgress[] {
  return sources.flatMap((source) => {
    const { mediaCollectionId, playbackMode, resetCount } = source;
    const progress =
      playbackMode === "random"
        ? rewoundRandom(source, deletedEntries)
        : progressAfter(source);
    return progress === undefined
      ? []
      : [
          {
            mediaCollectionId,
            playbackMode,
            progress: { ...progress, resetCount },
          },
        ];
  });
}

/** Identifies one collection and mode, the scope progress and resets share. */
export function progressKey(
  mediaCollectionId: string | null,
  playbackMode: PlaybackMode | null,
): string {
  return JSON.stringify([mediaCollectionId, playbackMode]);
}

/** Whether an entry was generated after its collection and mode were last reset. */
function followsReset(
  entry: RestorableEntry,
  { resetSequenceNumber }: ProgressSource,
): boolean {
  return entry.sequenceNumber >= (resetSequenceNumber ?? 0);
}

/** Returns random progress back at its earliest deleted pick, if it lost any. */
function rewoundRandom(
  source: ProgressSource,
  deletedEntries: readonly RestorableEntry[],
): PlaybackProgress | undefined {
  let earliest: RestorableEntry | undefined;
  for (const entry of deletedEntries) {
    if (
      entry.mediaCollectionId === source.mediaCollectionId &&
      entry.playbackMode === "random" &&
      followsReset(entry, source) &&
      (earliest === undefined || entry.sequenceNumber < earliest.sequenceNumber)
    ) {
      earliest = entry;
    }
  }
  return earliest?.playbackIndex == null
    ? undefined
    : { ...NO_PROGRESS, nextSelectionIndex: earliest.playbackIndex };
}

/** Returns ordered progress that resumes after the latest kept entry, or from the start. */
function progressAfter(source: ProgressSource): PlaybackProgress {
  const { latestKept } = source;
  return latestKept === undefined || !followsReset(latestKept, source)
    ? NO_PROGRESS
    : {
        ...NO_PROGRESS,
        lastMediaItemId: latestKept.mediaItemId,
        lastPosition: latestKept.playbackIndex,
      };
}
