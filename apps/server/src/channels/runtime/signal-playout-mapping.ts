import type { FollowingPlayout, PlayoutItem } from "@krazitv/krazi-brain";
import {
  SignalError,
  type CurrentPlayoutResult,
  type FollowingPlayoutResult,
  type SelectedPlayoutItem,
} from "@krazitv/signal";

import type {
  CurrentBroadcast,
  PlayoutFailure,
} from "../../playout/contracts.js";
import { resumeMessage } from "../../playout/resume-message.js";

/**
 * Carries kraziBrain's channel state onto the signal port unchanged in meaning,
 * wording the off-air resume time in `timeZone`. Only a current item carries
 * the broadcast profile, because only one can start a session.
 */
export function toCurrentPlayoutResult(
  { state, broadcastProfile }: CurrentBroadcast,
  timeZone: string,
): CurrentPlayoutResult {
  const base = {
    channelId: state.channelId,
    scheduleRevision: state.scheduleRevision,
    evaluatedAt: state.evaluatedAt,
  };
  if (state.kind === "current") {
    return {
      ...base,
      status: "current",
      mediaOffsetMs: state.currentItem.offsetMs,
      item: toSelectedPlayoutItem(state.currentItem, timeZone),
      broadcastProfile,
    };
  }
  return state.reason === "media_unavailable"
    ? {
        ...base,
        status: "no_current",
        reason: state.reason,
        scheduleEntryId: state.scheduleEntryId,
      }
    : { ...base, status: "no_current", reason: state.reason };
}

/**
 * Carries a following selection onto the signal port with the same status,
 * wording the off-air resume time in `timeZone`.
 */
export function toFollowingPlayoutResult(
  following: FollowingPlayout,
  timeZone: string,
): FollowingPlayoutResult {
  const base = {
    channelId: following.channelId,
    scheduleRevision: following.scheduleRevision,
  };
  return following.status === "selected"
    ? {
        ...base,
        status: "selected",
        items: following.items.map((item) =>
          toSelectedPlayoutItem(item, timeZone),
        ),
      }
    : { ...base, status: "stale_entry", items: [] };
}

/**
 * Turns a playout failure into the error a worker acts on. `unavailable` is
 * transient, so the worker fails and the next tune retries.
 */
export function playoutFailureError(
  failure: PlayoutFailure,
  channelId: string,
): Error {
  switch (failure.kind) {
    case "not_found":
      return new SignalError(
        "channel_not_found",
        `Channel ${channelId} was not found`,
        { channelId },
      );
    case "disabled":
      return new SignalError(
        "channel_disabled",
        `Channel ${channelId} is disabled`,
        { channelId },
      );
    case "unavailable":
      return new SignalError(
        "playout_unavailable",
        `Playout for channel ${channelId} is temporarily unavailable`,
        { channelId },
      );
    case "through_out_of_range":
      // Signal ports never ask past now, so this is a programming error.
      return new Error(
        `Playout read for channel ${channelId} asked past the request limit`,
      );
  }
}

/**
 * The media item an item airs, as the signal port names it. A clip with no file
 * has none, and nothing there tells one from another but its place.
 */
export function toSignalMediaItemId({
  mediaItemId,
}: {
  mediaItemId: string | null;
}): string {
  return mediaItemId ?? "";
}

/**
 * Keeps only the fields the signal port carries, dropping record
 * timestamps. Off-air time gains its on-screen message here, so SignalPackager
 * never sees a timezone.
 */
function toSelectedPlayoutItem(
  item: PlayoutItem,
  timeZone: string,
): SelectedPlayoutItem {
  if (item.type === "off_air") {
    return {
      kind: "off_air",
      channelId: item.channelId,
      scheduleRevision: item.scheduleRevision,
      startsAt: item.startsAt,
      endsAt: item.endsAt,
      message: resumeMessage(item.endsAt, timeZone),
    };
  }
  return {
    kind: "program",
    channelId: item.channelId,
    scheduleEntryId: item.scheduleEntryId,
    position: item.position,
    scheduleRevision: item.scheduleRevision,
    mediaItemId: toSignalMediaItemId(item),
    // A clip with no file, such as a held promo. No path is ever readable at "",
    // so the stand-in airs over it.
    mediaPath: item.mediaPath ?? "",
    hasAudio: item.hasAudio,
    hasVideo: item.hasVideo,
    sourceFacts: item.sourceFacts,
    sourceHints: item.sourceHints,
    loudnessLufs: item.loudnessLufs,
    clip:
      item.type === "clip"
        ? {
            kind: item.clipKind,
            canvasSource: {
              sourceFacts: item.show.sourceFacts,
              sourceHints: item.show.sourceHints,
            },
            programLoudnessLufs: item.show.loudnessLufs,
          }
        : null,
    title: item.title,
    startsAt: item.startsAt,
    endsAt: item.endsAt,
    durationMs: item.durationMs,
    startOffsetMs: item.startOffsetMs,
  };
}
