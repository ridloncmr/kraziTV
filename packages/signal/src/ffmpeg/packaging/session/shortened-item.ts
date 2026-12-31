import type { DurationMs } from "../../../runtime/clock.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";

/**
 * The most one item gives up, at its very end. Above what any two joins add,
 * each at most a frame of sound and one of picture at 10 fps, so one clip a break
 * keeps up with a show that gives up nothing.
 */
const MOST_SHORTENED_MS = 250;
/** The least an item, or the media in one, may last to give anything up. */
const SHORTEST_SHORTENED_MS = 2_000;

/**
 * An item cut short at its end so that the broadcast, `behindMs` behind the
 * schedule, is back on it when the item is over. Every FFmpeg process sends a
 * little more than it was asked for, and nothing else gives that back (ADR 0021).
 * A part of a program that goes on after a break gives up nothing, or the viewer
 * would miss that much of it. Nor does off-air time, whose silence before a late
 * boundary counts from its end, so a shorter one would bring the offline card sooner.
 */
export function shortenedItem(
  item: SignalPlayoutItem,
  behindMs: DurationMs,
): SignalPlayoutItem {
  if (item.kind === "off_air" || item.stopsMidMedia) return item;
  if (behindMs <= 0 || airtimeMsOf(item) < SHORTEST_SHORTENED_MS) return item;
  const owedMs = Math.min(MOST_SHORTENED_MS, behindMs);
  // Some of a tail always stays, because having one decides the encoding.
  const fromTailMs = Math.min(owedMs, Math.max(0, item.blackTailMs - 1));
  const fromMediaMs =
    item.playDurationMs < SHORTEST_SHORTENED_MS ? 0 : owedMs - fromTailMs;
  return {
    ...item,
    blackTailMs: item.blackTailMs - fromTailMs,
    playDurationMs: item.playDurationMs - fromMediaMs,
  };
}

/** How long an item airs, its black tail included. */
export function airtimeMsOf(item: SignalPlayoutItem): DurationMs {
  return item.kind === "off_air"
    ? item.airtimeMs
    : item.playDurationMs + item.blackTailMs;
}
