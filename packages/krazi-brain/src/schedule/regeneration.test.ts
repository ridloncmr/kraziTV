import { describe, expect, it } from "vitest";

import {
  NO_PROGRESS,
  type PlaybackMode,
  type ProgressSource,
  type RestorableEntry,
} from "./contracts.js";
import {
  findRegenerationBoundary,
  restorePlaybackProgress,
} from "./regeneration.js";

const NOW = 1_767_225_600_000;

// An entry's collection bookkeeping; the sequence number orders entries.
function entry(
  sequenceNumber: number,
  playbackMode: PlaybackMode,
  playbackIndex: number,
  mediaItemId = `item-${playbackIndex}`,
  mediaCollectionId: string | null = "collection-1",
): RestorableEntry {
  return {
    sequenceNumber,
    mediaItemId,
    mediaCollectionId,
    playbackMode,
    playbackIndex,
  };
}

describe("findRegenerationBoundary", () => {
  it("keeps the airing entry by starting at its end", () => {
    expect(findRegenerationBoundary({ endsAt: NOW + 1_000 }, NOW)).toBe(
      NOW + 1_000,
    );
  });

  it("starts at the effective current time when nothing is airing", () => {
    expect(findRegenerationBoundary(undefined, NOW)).toBe(NOW);
  });
});

// One collection and mode's progress row, never reset unless given.
function source(
  playbackMode: PlaybackMode,
  latestKept?: RestorableEntry,
  overrides: Partial<ProgressSource> = {},
): ProgressSource {
  return {
    mediaCollectionId: "collection-1",
    playbackMode,
    resetSequenceNumber: null,
    resetCount: 0,
    latestKept,
    ...overrides,
  };
}

// What restoring one source leaves, or undefined when it keeps its place.
function restoredProgress(
  from: ProgressSource,
  deletedEntries: readonly RestorableEntry[] = [],
) {
  return restorePlaybackProgress([from], deletedEntries)[0]?.progress;
}

describe("restorePlaybackProgress", () => {
  it("resumes ordered progress after its latest kept entry, with or without a deleted one", () => {
    const from = source("chronological", entry(11, "chronological", 2, "c"));
    const resumed = { ...NO_PROGRESS, lastMediaItemId: "c", lastPosition: 2 };

    expect(restoredProgress(from, [entry(12, "chronological", 3)])).toEqual(
      resumed,
    );
    expect(restoredProgress(from)).toEqual(resumed);
  });

  it("returns ordered progress to the beginning when no entry of it was kept", () => {
    expect(restoredProgress(source("episode"))).toEqual(NO_PROGRESS);
  });

  it("rewinds random progress to the earliest deleted entry's selection index", () => {
    expect(
      restoredProgress(source("random", entry(4, "random", 5)), [
        entry(6, "random", 7),
        entry(5, "random", 6),
      ]),
    ).toEqual({ ...NO_PROGRESS, nextSelectionIndex: 6 });
  });

  it("leaves random progress alone when no entry of its collection and mode was deleted", () => {
    expect(
      restoredProgress(source("random", entry(4, "random", 5)), [
        entry(5, "random", 9, "x", "collection-2"),
        entry(6, "chronological", 3),
        entry(7, "random", 8, "single", null),
      ]),
    ).toBeUndefined();
  });

  it("restores each collection and mode separately", () => {
    const restored = restorePlaybackProgress(
      [
        source("random"),
        source("chronological", entry(18, "chronological", 0, "a")),
        source(
          "chronological",
          entry(19, "chronological", 3, "d", "collection-2"),
          { mediaCollectionId: "collection-2" },
        ),
      ],
      [entry(20, "random", 7), entry(21, "chronological", 1)],
    );

    expect(restored).toEqual([
      {
        mediaCollectionId: "collection-1",
        playbackMode: "random",
        progress: { ...NO_PROGRESS, nextSelectionIndex: 7 },
      },
      {
        mediaCollectionId: "collection-1",
        playbackMode: "chronological",
        progress: { ...NO_PROGRESS, lastMediaItemId: "a", lastPosition: 0 },
      },
      {
        mediaCollectionId: "collection-2",
        playbackMode: "chronological",
        progress: { ...NO_PROGRESS, lastMediaItemId: "d", lastPosition: 3 },
      },
    ]);
  });
});

describe("restorePlaybackProgress after a progress reset", () => {
  // The reset recorded that entries from sequence number 20 on follow it.
  const reset = { resetSequenceNumber: 20, resetCount: 2 };

  it("never returns ordered progress to an entry kept from before the reset", () => {
    expect(
      restoredProgress(
        source("chronological", entry(19, "chronological", 4, "airing"), reset),
      ),
    ).toEqual({ ...NO_PROGRESS, resetCount: 2 });
  });

  it("restores from entries generated after the reset", () => {
    expect(
      restoredProgress(
        source("chronological", entry(20, "chronological", 2, "c"), reset),
      ),
    ).toEqual({
      ...NO_PROGRESS,
      lastMediaItemId: "c",
      lastPosition: 2,
      resetCount: 2,
    });
  });

  it("rewinds random progress after a reset under the current reset count", () => {
    // Pick 41 was drawn before the reset; the replacements are drawn under count 2.
    expect(
      restoredProgress(source("random", undefined, reset), [
        entry(19, "random", 41, "before"),
        entry(21, "random", 1),
        entry(22, "random", 2),
      ]),
    ).toEqual({ ...NO_PROGRESS, nextSelectionIndex: 1, resetCount: 2 });
  });

  it("leaves reset random progress alone when every deleted entry predates the reset", () => {
    expect(
      restoredProgress(source("random", undefined, reset), [
        entry(18, "random", 40),
        entry(19, "random", 41),
      ]),
    ).toBeUndefined();
  });
});
