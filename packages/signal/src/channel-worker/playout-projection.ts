import {
  isNonNegativeSafeInteger,
  isPositiveSafeInteger,
} from "@krazitv/process";

import { SignalError } from "../errors.js";
import type {
  ChannelId,
  CurrentPlayoutResult,
  FollowingPlayoutResult,
  PlayoutCursor,
  SelectedPlayoutItem,
} from "../playout/contracts.js";
import type { TimestampMs } from "../runtime/clock.js";
import type { SignalPlayoutItem } from "../signal-packager/contracts.js";
import type { AiringItem } from "./contracts.js";

type CurrentPlayout = Extract<CurrentPlayoutResult, { status: "current" }>;
type SelectedProgram = Extract<SelectedPlayoutItem, { kind: "program" }>;

/** Converts one atomic current-state projection into route-safe failures. */
export function requireCurrent(
  result: CurrentPlayoutResult,
  channelId: ChannelId,
): CurrentPlayout {
  if (result.channelId !== channelId) {
    throw invalidItem(channelId, "channel_mismatch");
  }
  if (result.status === "no_current") {
    throw new SignalError(
      result.reason === "media_unavailable"
        ? "media_unavailable"
        : "no_current_playout",
      result.reason === "media_unavailable"
        ? `Current media is unavailable for channel ${channelId}`
        : `Channel ${channelId} has no current playout item`,
      {
        channelId,
        reason: result.reason,
        ...(result.scheduleEntryId === undefined
          ? {}
          : { scheduleEntryId: result.scheduleEntryId }),
      },
    );
  }
  if (result.item.channelId !== channelId) {
    throw invalidItem(channelId, "item_channel_mismatch");
  }
  if (result.scheduleRevision !== result.item.scheduleRevision) {
    throw invalidItem(channelId, "schedule_revision_mismatch");
  }
  return result;
}

/** Names the selected item the way the provider and coordinator identify it. */
export function toAiringItem(item: SelectedPlayoutItem): AiringItem {
  const { startsAt, endsAt } = item;
  if (item.kind === "off_air") {
    return {
      cursor: { kind: "off_air", endsAt },
      startsAt,
      endsAt,
      content: null,
    };
  }
  const { scheduleEntryId, position, mediaItemId, startOffsetMs } = item;
  return {
    cursor: { kind: "program", scheduleEntryId, position },
    startsAt,
    endsAt,
    content: { mediaItemId, startOffsetMs },
  };
}

/** Whether two cursors name the same item of an entry, or the same off-air time. */
export function isSameCursor(a: PlayoutCursor, b: PlayoutCursor): boolean {
  return a.kind === "program"
    ? b.kind === "program" &&
        a.scheduleEntryId === b.scheduleEntryId &&
        a.position === b.position
    : b.kind === "off_air" && a.endsAt === b.endsAt;
}

/**
 * Whether two items are one and the same, wherever each ends. Off-air time is
 * named by its cursor alone, since a purge may move its start.
 */
export function isSameItem(a: AiringItem, b: AiringItem): boolean {
  if (!isSameCursor(a.cursor, b.cursor)) return false;
  return (
    a.content === null ||
    (a.startsAt === b.startsAt &&
      a.content.mediaItemId === b.content?.mediaItemId &&
      a.content.startOffsetMs === b.content.startOffsetMs)
  );
}

/**
 * Reads where the airing item now ends from what airs at `at` (ADR 0015). The
 * same item with another end moves the boundary there, earlier for a cut or
 * back for a withdrawn one, but never past `playsUntil`, the end its FFmpeg
 * process was started for. Anything else airing means the cut already passed,
 * so the boundary is `at`; an off-air interval counts as something else once
 * its end moved, because its end names it and its card shows it. No current
 * playout, another channel's answer, or a lookup made at or after the boundary
 * changes nothing: the coordinator settles those there.
 */
export function findMovedEnd(
  result: CurrentPlayoutResult,
  channelId: ChannelId,
  airing: AiringItem,
  playsUntil: TimestampMs,
  at: TimestampMs,
): AiringItem | undefined {
  if (
    result.status !== "current" ||
    result.channelId !== channelId ||
    result.item.channelId !== channelId ||
    at >= airing.endsAt
  ) {
    return undefined;
  }
  const now = toAiringItem(result.item);
  if (!isSameItem(airing, now)) return { ...airing, endsAt: at };
  return now.endsAt === airing.endsAt || now.endsAt > playsUntil
    ? undefined
    : now;
}

/** Preserves the absolute end while translating selected playout for packaging. */
export function toSignalItem(
  current: CurrentPlayout,
  channelId: ChannelId,
): SignalPlayoutItem {
  const airtimeMs = current.item.endsAt - current.evaluatedAt;
  const item =
    current.item.kind === "program"
      ? toPackagedProgram(
          current.item,
          current.evaluatedAt,
          current.mediaOffsetMs,
          airtimeMs,
        )
      : toPackagedOffAir(current.item, airtimeMs);
  // An off-air interval joined before its start, or with nothing to say, would
  // air time or text kraziBrain never chose; an offset before a program's own
  // start would do the same.
  const offsetValid =
    current.item.kind === "off_air"
      ? current.evaluatedAt >= current.item.startsAt &&
        current.item.message !== ""
      : isNonNegativeSafeInteger(current.item.startOffsetMs) &&
        isNonNegativeSafeInteger(
          current.mediaOffsetMs - current.item.startOffsetMs,
        );
  if (
    !Number.isSafeInteger(current.evaluatedAt) ||
    !Number.isSafeInteger(current.item.endsAt) ||
    !offsetValid ||
    !isPositiveSafeInteger(
      item.kind === "program" ? item.playDurationMs : item.airtimeMs,
    )
  ) {
    throw invalidItem(channelId, "invalid_current_timing");
  }
  return item;
}

/**
 * Accepts only the channel's item that begins exactly at the airing boundary;
 * anything else is stale selection because the worker must never guess.
 */
export function selectContiguousFollowing(
  result: FollowingPlayoutResult,
  channelId: ChannelId,
  boundaryAt: TimestampMs,
): SelectedPlayoutItem | undefined {
  if (result.status !== "selected" || result.channelId !== channelId) {
    return undefined;
  }
  const item = result.items[0];
  if (
    item === undefined ||
    item.channelId !== channelId ||
    item.scheduleRevision !== result.scheduleRevision ||
    item.startsAt !== boundaryAt ||
    !Number.isSafeInteger(item.endsAt) ||
    item.endsAt <= item.startsAt ||
    (item.kind === "program" &&
      (!isNonNegativeSafeInteger(item.startOffsetMs) ||
        item.startOffsetMs >= item.durationMs))
  ) {
    return undefined;
  }
  return item;
}

/** Plays a following item from its selected offset for its scheduled airtime. */
export function toFollowingSignalItem(
  item: SelectedPlayoutItem,
): SignalPlayoutItem {
  const airtimeMs = item.endsAt - item.startsAt;
  return item.kind === "program"
    ? toPackagedProgram(item, item.startsAt, item.startOffsetMs, airtimeMs)
    : toPackagedOffAir(item, airtimeMs);
}

/**
 * Builds the packaging input for a program airing at `airsAt`, from
 * `mediaOffsetMs` for `airtimeMs`. Media plays for as much of the airtime as
 * it covers and a black tail fills the rest, so short media never leaves the
 * signal quiet before the boundary.
 */
function toPackagedProgram(
  item: SelectedProgram,
  airsAt: TimestampMs,
  mediaOffsetMs: number,
  airtimeMs: number,
): SignalPlayoutItem {
  const playDurationMs = Math.min(airtimeMs, item.durationMs - mediaOffsetMs);
  return {
    kind: "program",
    channelId: item.channelId,
    scheduleEntryId: item.scheduleEntryId,
    mediaItemId: item.mediaItemId,
    mediaPath: item.mediaPath,
    hasAudio: item.hasAudio,
    hasVideo: item.hasVideo,
    sourceFacts: item.sourceFacts,
    sourceHints: item.sourceHints,
    canvasSource: item.clip?.canvasSource ?? null,
    clipLoudness: item.clip && {
      ownLufs: item.loudnessLufs,
      programLufs: item.clip.programLoudnessLufs,
    },
    startsAt: item.startsAt,
    startOffsetMs: item.startOffsetMs,
    mediaOffsetMs,
    airsAt,
    playDurationMs,
    blackTailMs: airtimeMs - playDurationMs,
    stopsMidMedia: mediaOffsetMs + airtimeMs < item.durationMs,
  };
}

/**
 * Builds the packaging input for off-air time showing its message for
 * `airtimeMs`.
 */
function toPackagedOffAir(
  item: Extract<SelectedPlayoutItem, { kind: "off_air" }>,
  airtimeMs: number,
): SignalPlayoutItem {
  return {
    kind: "off_air",
    channelId: item.channelId,
    message: item.message,
    startsAt: item.startsAt,
    airtimeMs,
  };
}

/** Creates a safe invalid-projection error without exposing a media path. */
function invalidItem(channelId: ChannelId, reason: string): SignalError {
  return new SignalError(
    "invalid_playout_item",
    `Channel ${channelId} returned an invalid current playout item`,
    { channelId, reason },
  );
}
