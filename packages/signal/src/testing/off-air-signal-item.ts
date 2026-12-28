import type { SignalPlayoutItem } from "../signal-packager/contracts.js";

/** The off-air form of what a session transmits, for tests that vary one. */
export type OffAirSignalItem = Extract<SignalPlayoutItem, { kind: "off_air" }>;

/**
 * A planned off-air interval airing for a minute, on `programSignalItem`'s
 * channel. Tests state only what they depend on.
 */
export function offAirSignalItem(
  overrides: Partial<OffAirSignalItem> = {},
): OffAirSignalItem {
  return {
    kind: "off_air",
    channelId: "channel-1",
    message: "Programming resumes at 8:00 PM",
    startsAt: 0,
    airtimeMs: 60_000,
    ...overrides,
  };
}
