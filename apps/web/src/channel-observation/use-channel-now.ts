import { useEffect } from "react";
import { resourcePath } from "../http/api-client.js";
import type { ChannelState } from "../http/contracts/channels.js";
import { useResource } from "../http/resources/use-resource.js";

// The least wait before the read at an item's end, so an answer from just
// before that end cannot start a run of reads.
const SHORTEST_WAIT_MS = 1_000;

/**
 * Reads what a channel airs: every `pollMs`, for schedule changes, and again
 * when the item on the air ends, so a break shorter than the poll is never
 * missed and one never outstays its return time. The wait comes from the
 * server's own two instants, never the browser's clock, and an answer whose
 * item has already ended is left to the poll. A null channel is not read.
 */
export function useChannelNow(
  channelId: string | null,
  visible: boolean,
  pollMs: number,
) {
  const now = useResource<ChannelState>(
    channelId === null ? null : `${resourcePath("channels", channelId)}/now`,
    visible,
    pollMs,
  );
  const { data, refresh } = now;
  useEffect(() => {
    if (!visible || !data?.currentItem) return;
    const untilEnd =
      Date.parse(data.currentItem.endsAt) - Date.parse(data.evaluatedAt);
    // The poll reads before a later end does, and asks again from there.
    if (untilEnd <= 0 || untilEnd > pollMs) return;
    const timer = setTimeout(refresh, Math.max(untilEnd, SHORTEST_WAIT_MS));
    return () => clearTimeout(timer);
  }, [data, visible, pollMs, refresh]);
  return now;
}
