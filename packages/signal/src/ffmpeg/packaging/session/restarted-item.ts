import type { DurationMs } from "../../../runtime/clock.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";

/**
 * The least media worth a restart. FFmpeg takes one to two seconds to its first
 * output, so with less left the item would only flash up after its card.
 */
const SHORTEST_RESTART_MS = 3_000;

/**
 * What is left of an item once the broadcast is `reachedMs` into it, due when it
 * would have been, so its new process makes up for its own start. Undefined when
 * too little of its media is left. Off-air time looks the same throughout, and
 * the next commit ends it, so it starts over whole.
 */
export function restartedItem(
  item: SignalPlayoutItem,
  reachedMs: DurationMs,
): SignalPlayoutItem | undefined {
  if (item.kind === "off_air") return item;
  const playDurationMs = item.playDurationMs - reachedMs;
  if (playDurationMs < SHORTEST_RESTART_MS) return undefined;
  return {
    ...item,
    mediaOffsetMs: item.mediaOffsetMs + reachedMs,
    airsAt: item.airsAt + reachedMs,
    playDurationMs,
  };
}
