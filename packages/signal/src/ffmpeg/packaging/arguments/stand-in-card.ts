import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";

// The owner's wording for an item that cannot air. Unlike the off-air screen's,
// it names no time: the session cannot know when programming resumes.
const STAND_IN_MESSAGE = "Programming offline";

/**
 * The off-air interval that stands in for an item that cannot air (ADR 0020),
 * read from nothing, for at most the item's whole airtime. The next commit
 * truncates it, so it never needs the time actually left.
 */
export function standInCard(
  item: SignalPlayoutItem,
): Extract<SignalPlayoutItem, { kind: "off_air" }> {
  return {
    kind: "off_air",
    channelId: item.channelId,
    message: STAND_IN_MESSAGE,
    startsAt: item.startsAt,
    airtimeMs:
      item.kind === "off_air"
        ? item.airtimeMs
        : item.playDurationMs + item.blackTailMs,
  };
}
