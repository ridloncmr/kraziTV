import type { DurationMs } from "../../../runtime/clock.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";

/** The most one item's media gives up: two or three frames, at its very end. */
const MOST_SHORTENED_MS = 100;
/** An item too short to give up that much without it being noticed. */
const SHORTEST_SHORTENED_MS = 1_000;
/**
 * How far behind the output may run before a show gives up any of its end. A
 * show may go on after a break from exactly where it stopped, which nothing here
 * says, so what its joins added is left to the clips, whose ends nobody misses.
 * Two joins add at most about this much.
 */
const SHOW_ALLOWANCE_MS = 200;

/**
 * An item cut short at its end so that the broadcast, `behindMs` behind the
 * schedule, is back on it when the item is over. Every FFmpeg process sends a
 * little more than it was asked for, and nothing else gives that back
 * (ADR 0021). Black and off-air time give up all of it, because they lose nothing
 * and add the most: their near-silent sound leaves up to 0.1 s after each.
 */
export function shortenedItem(
  item: SignalPlayoutItem,
  behindMs: DurationMs,
): SignalPlayoutItem {
  if (behindMs <= 0 || airtimeMsOf(item) < SHORTEST_SHORTENED_MS) return item;
  if (item.kind === "off_air") {
    return { ...item, airtimeMs: item.airtimeMs - behindMs };
  }
  if (item.blackTailMs > 0) {
    // Some of the tail always stays, because having one decides the encoding.
    return { ...item, blackTailMs: Math.max(1, item.blackTailMs - behindMs) };
  }
  const isClip = item.canvasSource !== null;
  const owedMs = isClip ? behindMs : Math.max(0, behindMs - SHOW_ALLOWANCE_MS);
  return {
    ...item,
    playDurationMs: item.playDurationMs - Math.min(MOST_SHORTENED_MS, owedMs),
  };
}

/** How long an item airs, its black tail included. */
export function airtimeMsOf(item: SignalPlayoutItem): DurationMs {
  return item.kind === "off_air"
    ? item.airtimeMs
    : item.playDurationMs + item.blackTailMs;
}
