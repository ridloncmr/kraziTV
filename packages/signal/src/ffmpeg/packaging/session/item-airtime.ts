import type { DurationMs, TimestampMs } from "../../../runtime/clock.js";
import type { SignalPlayoutItem } from "../../../signal-packager/contracts.js";
import {
  READ_AHEAD_MS,
  sessionBacklogMs,
} from "../arguments/ffmpeg-arguments.js";
import { airtimeMsOf, isClip, shortenedItem } from "./shortened-item.js";

/** About what a card's FFmpeg takes to its first output: 0.7 to 1.2 s measured. */
const CARD_START_MS = 1_000;
/** What an item may fall short of its airtime without a card: a few frames. */
const SHORTEST_CARD_MS = 150;
/**
 * The most a card may hold back for items before it that ran over their
 * boundary. Bounded, because a viewer who tuned in since never got that time.
 * As much as a card that started at once would run over by: with less, a break
 * of cut-off files whose cards start fast would add up without limit.
 */
const MAX_CARRIED_MS = CARD_START_MS;

/**
 * Compares what the committed items have sent with their airtime, so a file cut
 * off before its cataloged length still ends at its boundary (ADR 0020), and so
 * what every item runs over by is taken off a later one instead of adding up
 * (ADR 0021). Output positions are milliseconds along the broadcast's own timeline.
 */
export class ItemAirtime {
  /**
   * Where the committed item should start in the output. None for a session's
   * first item, which starts with a backlog. Off-air time, which does not say
   * when it is due, keeps the one from before it.
   */
  private itemStart:
    | {
        at: TimestampMs;
        ms: DurationMs;
        /** What its process gives up that the output turned out not to be behind by. */
        shortMs: DurationMs;
      }
    | undefined;
  /**
   * How far behind the schedule the committed item will leave the output, but
   * for what its own process adds, which only its end shows.
   */
  private behindMs: DurationMs = 0;
  /** Whether the committed item is a clip. */
  private isClipAiring = false;

  /** Where the session's first item began in the output. */
  private firstItemMs: DurationMs = 0;

  /** Takes how long the broadcast may be silent before a late boundary's card. */
  constructor(private readonly stallTimeoutMs: DurationMs) {}

  /**
   * Marks a committed item's start: the output's end, or a little sooner when
   * the items before it ran over, as a card that was quick to start does. What
   * they ran over then counts as this item's, so a break of cut-off files does
   * not put the viewer further behind the schedule with each. `coveredUntil` is
   * when a card before it gave way: one that covered a late boundary kept the
   * viewer supplied until then, so the item's own time counts from there. `sent`
   * is the item as its process was asked for it, shortened or not.
   */
  start(
    item: SignalPlayoutItem,
    sent: SignalPlayoutItem,
    outputEndMs: DurationMs,
    coveredUntil: TimestampMs | undefined,
  ): void {
    const previous = this.itemStart;
    const givenUpMs = airtimeMsOf(item) - airtimeMsOf(sent);
    this.behindMs = 0;
    this.isClipAiring = isClip(item);
    if (item.kind === "off_air") {
      // A card kept the viewer supplied for a time that cannot be told here.
      if (coveredUntil !== undefined) this.itemStart = undefined;
      return;
    }
    const at = Math.max(item.airsAt, coveredUntil ?? item.airsAt);
    const dueMs =
      previous === undefined ? outputEndMs : previous.ms + at - previous.at;
    const ms = Math.min(
      outputEndMs,
      Math.max(outputEndMs - MAX_CARRIED_MS, dueMs),
    );
    const behindMs = outputEndMs - ms - givenUpMs;
    this.itemStart = { at, ms, shortMs: Math.max(0, -behindMs) };
    this.behindMs = behindMs;
  }

  /**
   * Marks that something else now airs in the committed item's place. A card and
   * a restart are both timed from when the item was due, which already gives back
   * what the output was behind, so the next item must not give it up again.
   */
  replaceItem(): void {
    this.behindMs = 0;
  }

  /**
   * The next item as its process should send it: without what the output will be
   * behind by.
   */
  shorten(item: SignalPlayoutItem): SignalPlayoutItem {
    return shortenedItem(item, this.behindMs, this.isClipAiring);
  }

  /**
   * Marks that the session's first item has yet to begin at the output's end,
   * backlog included, because no viewer can start on what was sent before.
   */
  startFirstItemOver(outputEndMs: DurationMs): void {
    this.firstItemMs = outputEndMs;
  }

  /**
   * How far into the committed item the broadcast has got, a card that covered
   * part of it included. Negative while a session's first item is still sending
   * the backlog it started with.
   */
  reachedMs(item: SignalPlayoutItem, outputEndMs: DurationMs): DurationMs {
    const startMs =
      this.itemStart?.ms ?? this.firstItemMs + sessionBacklogMs(item);
    return outputEndMs - startMs;
  }

  /**
   * How long after `now` an item whose process ended needs a card. One cut off
   * needs it as what it sent runs out: sooner puts the viewer behind the
   * schedule for good, and later takes time they never get back. One that filled
   * its airtime needs it only if the boundary is late, after the usual silence,
   * and no sooner than it runs out, which a late start of its own puts off.
   * Undefined leaves that silence alone, when there is nothing to compare.
   */
  cardDelayMs(
    item: SignalPlayoutItem,
    outputEndMs: DurationMs,
    now: TimestampMs,
  ): DurationMs | undefined {
    const sent = this.measure(item, outputEndMs);
    if (sent === undefined) return undefined;
    const cutOff =
      sent.airtimeEndsAt - Math.max(now, sent.runsOutAt) > SHORTEST_CARD_MS;
    const beforeRunningOut = sent.runsOutAt - CARD_START_MS;
    const silentTooLong =
      Math.max(now, sent.airtimeEndsAt - READ_AHEAD_MS) + this.stallTimeoutMs;
    const cardAt = cutOff
      ? beforeRunningOut
      : Math.max(silentTooLong, beforeRunningOut);
    return Math.max(0, cardAt - now);
  }

  /**
   * Since when the broadcast counts as silent. A cut-off file whose held frame
   * filled its airtime was all sent long before its boundary, which costs the
   * viewer nothing: its silence starts no sooner than a whole file's would, or
   * its boundary, and a next item a moment late, would each start a card.
   */
  silentSince(
    item: SignalPlayoutItem,
    outputEndMs: DurationMs,
    lastOutputAt: TimestampMs,
  ): TimestampMs {
    const sent = this.measure(item, outputEndMs);
    if (
      sent === undefined ||
      sent.airtimeEndsAt - sent.runsOutAt > SHORTEST_CARD_MS
    ) {
      return lastOutputAt;
    }
    return Math.max(lastOutputAt, sent.airtimeEndsAt - READ_AHEAD_MS);
  }

  /** When what the item sent runs out, and when its airtime does; none unmeasured. */
  private measure(
    item: SignalPlayoutItem,
    outputEndMs: DurationMs,
  ): { runsOutAt: TimestampMs; airtimeEndsAt: TimestampMs } | undefined {
    if (this.itemStart === undefined || item.kind === "off_air") {
      return undefined;
    }
    const sentMs = outputEndMs - this.itemStart.ms;
    if (sentMs <= 0) return undefined;
    return {
      runsOutAt: this.itemStart.at + sentMs,
      airtimeEndsAt: item.airsAt + airtimeMsOf(item) - this.itemStart.shortMs,
    };
  }
}
