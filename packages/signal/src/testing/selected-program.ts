import type { SelectedPlayoutItem } from "../playout/contracts.js";

/** A program, segment, or clip as kraziBrain selects it. */
export type SelectedProgram = Extract<SelectedPlayoutItem, { kind: "program" }>;

/**
 * A program that airs for ten seconds from its media's start, with picture and
 * sound and nothing else known of it. Tests state only what they depend on.
 */
export function selectedProgram(
  overrides: Partial<SelectedProgram> = {},
): SelectedProgram {
  const { startsAt = 0 } = overrides;
  return {
    kind: "program",
    channelId: "channel-1",
    scheduleEntryId: "entry-1",
    position: 0,
    scheduleRevision: 7,
    mediaItemId: "media-1",
    mediaPath: "C:/media/movie.mkv",
    hasAudio: true,
    hasVideo: true,
    sourceFacts: null,
    sourceHints: null,
    loudnessLufs: null,
    clip: null,
    title: "Movie",
    startsAt,
    endsAt: startsAt + 10_000,
    durationMs: 10_000,
    startOffsetMs: 0,
    ...overrides,
  };
}
