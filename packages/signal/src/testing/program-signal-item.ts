import type { SignalPlayoutItem } from "../signal-packager/contracts.js";

/** The program form of what a session transmits, for tests that vary one. */
export type ProgramSignalItem = Extract<SignalPlayoutItem, { kind: "program" }>;

/**
 * A program with picture and sound, joined at its media's start and airing for
 * a second with no black tail and unknown source facts. Tests state only what
 * they depend on.
 */
export function programSignalItem(
  overrides: Partial<ProgramSignalItem> = {},
): ProgramSignalItem {
  return {
    kind: "program",
    channelId: "channel-1",
    scheduleEntryId: "entry-1",
    mediaItemId: "media-1",
    mediaPath: "C:/media/My Movie.mkv",
    hasAudio: true,
    hasVideo: true,
    sourceFacts: null,
    sourceHints: null,
    canvasSource: null,
    clipLoudness: null,
    startsAt: 0,
    startOffsetMs: 0,
    mediaOffsetMs: 0,
    airsAt: 0,
    playDurationMs: 1_000,
    blackTailMs: 0,
    stopsMidMedia: false,
    ...overrides,
  };
}
