import type { RunningBroadcast } from "@krazitv/signal";

import { toApiTimestamp } from "../../http/api-timestamp.js";
import type { VideoEncoderService } from "../../video-encoder/video-encoder-service.js";

type RunningProgram = Extract<RunningBroadcast["item"], { kind: "program" }>;

/** What a channel is sending, as the now route answers it. */
type BroadcastState = Pick<RunningBroadcast, "plan" | "standIn"> & {
  /** Its own item, because the runtime may have moved past the schedule's. */
  item:
    | (Pick<
        RunningProgram,
        "scheduleEntryId" | "mediaItemId" | "sourceFacts"
      > & { type: "program"; startsAt: string })
    | { type: "off_air"; startsAt: string };
  /** What the server encodes with now, whatever this item got. */
  encoder: ReturnType<VideoEncoderService["report"]>;
};

/**
 * Shapes a running broadcast for a screen that explains it. The plan passes
 * through whole, so it always matches the logged `signal_item_planned`.
 */
export function toApiBroadcast(
  { item, plan, standIn }: RunningBroadcast,
  encoder: BroadcastState["encoder"],
): BroadcastState {
  return { item: toApiBroadcastItem(item), plan, standIn, encoder };
}

// Names the kind `type` and words the instant as the route's playout items do.
function toApiBroadcastItem(
  item: RunningBroadcast["item"],
): BroadcastState["item"] {
  const startsAt = toApiTimestamp(item.startsAt);
  if (item.kind === "off_air") return { type: item.kind, startsAt };
  return {
    type: item.kind,
    scheduleEntryId: item.scheduleEntryId,
    mediaItemId: item.mediaItemId,
    startsAt,
    sourceFacts: item.sourceFacts,
  };
}
