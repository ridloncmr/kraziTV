import type { RunningBroadcast, SignalPlayoutItem } from "./contracts.js";

/**
 * Describes what a session airs. It picks each field out by name, so an
 * item's media path can never reach a screen through it.
 */
export function describeBroadcast(
  item: SignalPlayoutItem,
  airing: Pick<RunningBroadcast, "plan" | "standIn">,
): RunningBroadcast {
  return {
    item:
      item.kind === "off_air"
        ? { kind: "off_air", startsAt: item.startsAt }
        : {
            kind: "program",
            scheduleEntryId: item.scheduleEntryId,
            mediaItemId: item.mediaItemId,
            startsAt: item.startsAt,
            sourceFacts: item.sourceFacts,
          },
    plan: airing.plan,
    standIn: airing.standIn,
  };
}
