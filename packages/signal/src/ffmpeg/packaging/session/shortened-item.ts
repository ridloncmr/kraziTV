import type { DurationMs } from "../../../runtime/clock.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";

/** The most one item's media gives up: two or three frames, at its very end. */
const MOST_SHORTENED_MS = 100;
/** The least an item, or the media in one, may last to give anything up. */
const SHORTEST_SHORTENED_MS = 2_000;
/**
 * How far behind the output may run before a show gives up any of its end. A
 * show may go on after a break from exactly where it stopped, which nothing here
 * says, so what its joins added is left to the clips, whose ends nobody misses.
 * Two joins add at most about this much.
 */
const SHOW_ALLOWANCE_MS = 200;
/**
 * The same for a show that starts after a clip, so on a channel whose breaks give
 * the time back: about what the card of a cut-off clip may leave to give back.
 */
const SHOW_AFTER_CLIP_ALLOWANCE_MS = 1_000;

/**
 * An item cut short at its end so that the broadcast, `behindMs` behind the
 * schedule, is back on it when the item is over. Every FFmpeg process sends a
 * little more than it was asked for, and nothing else gives that back
 * (ADR 0021). Black and off-air time give up all of it, because they lose nothing
 * and add the most: their near-silent sound leaves up to 0.1 s after each.
 * `afterClip` says whether the item before it is a clip.
 */
export function shortenedItem(
  item: SignalPlayoutItem,
  behindMs: DurationMs,
  afterClip: boolean,
): SignalPlayoutItem {
  if (behindMs <= 0 || airtimeMsOf(item) < SHORTEST_SHORTENED_MS) return item;
  if (item.kind === "off_air") {
    return { ...item, airtimeMs: item.airtimeMs - behindMs };
  }
  // Some of a tail always stays, because having one decides the encoding.
  const fromTailMs = Math.min(behindMs, Math.max(0, item.blackTailMs - 1));
  // Media with a tail after it ends there, so nothing goes on from where it stops.
  const mayGoOn = !isClip(item) && item.blackTailMs === 0;
  const allowanceMs = afterClip
    ? SHOW_AFTER_CLIP_ALLOWANCE_MS
    : SHOW_ALLOWANCE_MS;
  const owedMs = behindMs - fromTailMs - (mayGoOn ? allowanceMs : 0);
  const fromMediaMs =
    item.playDurationMs < SHORTEST_SHORTENED_MS
      ? 0
      : Math.min(MOST_SHORTENED_MS, Math.max(0, owedMs));
  return {
    ...item,
    blackTailMs: item.blackTailMs - fromTailMs,
    playDurationMs: item.playDurationMs - fromMediaMs,
  };
}

/** Whether an item is a clip, which alone airs on another item's canvas. */
export function isClip(item: SignalPlayoutItem): boolean {
  return item.kind === "program" && item.canvasSource !== null;
}

/** How long an item airs, its black tail included. */
export function airtimeMsOf(item: SignalPlayoutItem): DurationMs {
  return item.kind === "off_air"
    ? item.airtimeMs
    : item.playDurationMs + item.blackTailMs;
}
