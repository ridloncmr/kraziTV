import {
  NO_PROGRESS,
  type PlaybackMode,
  type PlaybackProgress,
  type ProgressReset,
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
 * Returns the progress each collection and mode the deleted entries drew
 * from goes back to, so regenerated entries continue where the kept schedule
 * ends and a collection or mode the deletion never touched keeps its place.
 * An ordered mode resumes after its latest kept entry, or from the beginning
 * when none was kept; random rewinds to its earliest deleted selection index.
 * Results follow each one's earliest deleted entry. Entries without a
 * collection (single items, or a deleted collection) carry nothing to
 * restore. An entry generated before its collection and mode were last
 * reset is ignored, so restoration never returns to pre-reset progress; a
 * collection and mode none of whose deleted entries follow its reset keeps
 * the reset progress. Restored progress carries the current reset count, so
 * random never returns to an order from before the latest progress reset.
 */
export function restorePlaybackProgress(
  deletedEntries: readonly RestorableEntry[],
  keptEntries: readonly RestorableEntry[],
  resets: readonly ProgressReset[] = [],
): CollectionProgress[] {
  const resetOf = new Map(
    resets.map((reset) => [
      progressKey(reset.mediaCollectionId, reset.playbackMode),
      reset,
    ]),
  );
  // Entries without a collection or mode never match a reset.
  const followsReset = (entry: RestorableEntry) =>
    entry.sequenceNumber >=
    (resetOf.get(progressKey(entry.mediaCollectionId, entry.playbackMode))
      ?.resetSequenceNumber ?? 0);
  const kept = keptEntries.filter(followsReset);
  const earliestFirst = deletedEntries
    .filter(followsReset)
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  const restored = new Map<string, CollectionProgress>();
  for (const entry of earliestFirst) {
    const { mediaCollectionId, playbackMode, playbackIndex } = entry;
    if (
      mediaCollectionId === null ||
      playbackMode === null ||
      playbackIndex === null
    ) {
      continue;
    }
    const key = progressKey(mediaCollectionId, playbackMode);
    if (restored.has(key)) continue;
    const progress =
      playbackMode === "random"
        ? { ...NO_PROGRESS, nextSelectionIndex: playbackIndex }
        : progressAfter(latestEntry(kept, mediaCollectionId, playbackMode));
    restored.set(key, {
      mediaCollectionId,
      playbackMode,
      progress: { ...progress, resetCount: resetOf.get(key)?.resetCount ?? 0 },
    });
  }
  return [...restored.values()];
}

/** Identifies one collection and mode, the scope progress and resets share. */
export function progressKey(
  mediaCollectionId: string | null,
  playbackMode: PlaybackMode | null,
): string {
  return JSON.stringify([mediaCollectionId, playbackMode]);
}

/** Returns the latest entry of one collection and mode, if there is one. */
function latestEntry(
  entries: readonly RestorableEntry[],
  mediaCollectionId: string,
  playbackMode: PlaybackMode,
): RestorableEntry | undefined {
  let latest: RestorableEntry | undefined;
  for (const entry of entries) {
    if (
      entry.mediaCollectionId === mediaCollectionId &&
      entry.playbackMode === playbackMode &&
      (latest === undefined || entry.sequenceNumber > latest.sequenceNumber)
    ) {
      latest = entry;
    }
  }
  return latest;
}

/** Returns ordered progress that resumes after `entry`, or from the start without one. */
function progressAfter(entry: RestorableEntry | undefined): PlaybackProgress {
  return entry === undefined
    ? NO_PROGRESS
    : {
        ...NO_PROGRESS,
        lastMediaItemId: entry.mediaItemId,
        lastPosition: entry.playbackIndex,
      };
}
