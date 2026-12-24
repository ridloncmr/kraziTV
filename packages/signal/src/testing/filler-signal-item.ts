import type { SignalPlayoutItem } from "../signal-packager/contracts.js";

/** The filler form of what a session transmits, for tests that vary one. */
export type FillerSignalItem = Extract<SignalPlayoutItem, { kind: "filler" }>;

/**
 * Planned filler airing for a minute, on `programSignalItem`'s channel. Tests
 * state only what they depend on.
 */
export function fillerSignalItem(
  overrides: Partial<FillerSignalItem> = {},
): FillerSignalItem {
  return {
    kind: "filler",
    channelId: "channel-1",
    message: "Programming resumes at 8:00 PM",
    startsAt: 0,
    airtimeMs: 60_000,
    ...overrides,
  };
}
