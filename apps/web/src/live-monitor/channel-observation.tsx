import { useState } from "react";
import { displayDuration } from "../controls/formatting/display-duration.js";
import {
  displayClockTime,
  displayTimeRange,
} from "../controls/formatting/display-time.js";
import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import type { ProgramId } from "../desktop/contracts.js";
import { resourcePath } from "../http/api-client.js";
import type { Channel, ChannelState } from "../http/contracts/channels.js";
import { useResource } from "../http/resources/use-resource.js";
import { startingChannel } from "../channel-tuning/channel-dial.js";
import { readTvMemory, rememberTv } from "../channel-tuning/tv-memory.js";
import {
  airingLabel,
  clipWords,
  offAirWords,
  onAirLabel,
} from "../channel-observation/airing-words.js";
import { BroadcastPanel } from "./broadcast/broadcast-panel.js";

/**
 * Live Monitor's view of one channel's current state; offsets are never
 * advanced by browser time. It opens on the channel last chosen here, even a
 * disabled one, else the first enabled one, because it is opened for an answer at once. With no
 * channels, the empty state opens My Channels.
 */
export function ChannelObservation({
  visible,
  openProgram,
}: {
  visible: boolean;
  /** Opens another program, such as My Channels when there is nothing to observe. */
  openProgram: (id: ProgramId) => void;
}) {
  const channels = useResource<Channel[]>("/channels", visible);
  const [memory] = useState(readTvMemory);
  // The owner's choice in this window; until there is one, the monitor shows
  // the channel this browser last chose here, enabled or not, since it reports
  // a disabled channel's state too, else the first enabled one.
  const [chosen, setChosen] = useState<string>();
  const selected =
    chosen ??
    (channels.data &&
      (
        channels.data.find(
          (channel) => channel.id === memory.monitorChannelId,
        ) ?? startingChannel(channels.data, [])
      )?.id) ??
    "";
  const path = selected ? resourcePath("channels", selected) : null;
  const now = useResource<ChannelState>(
    path ? `${path}/now` : null,
    visible,
    10_000,
  );
  // Only a read list with channels in it has anything to choose from; while
  // it loads, or when it could not be read, Refresh shows alone.
  const listed = (channels.data?.length ?? 0) > 0;
  return (
    <>
      <div className="inline-form">
        {listed && (
          <label>
            Channel
            <select
              value={selected}
              onChange={(event) => {
                setChosen(event.target.value);
                rememberTv({ monitorChannelId: event.target.value });
              }}
            >
              {!selected && <option value="">Choose a channel</option>}
              {channels.data?.map((channel) => (
                <option value={channel.id} key={channel.id}>
                  {channel.number} · {channel.name}
                  {channel.enabled ? "" : " (disabled)"}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          disabled={now.loading}
          onClick={() => {
            channels.refresh();
            now.refresh();
          }}
        >
          Refresh
        </button>
      </div>
      <RequestFeedback
        loading={channels.loading || now.loading}
        error={channels.error}
      />
      {channels.data?.length === 0 && (
        <p className="empty-state">
          No channels yet. Create one in My Channels.{" "}
          <button type="button" onClick={() => openProgram("channels")}>
            Open My Channels
          </button>
        </p>
      )}
      {!selected && (channels.data?.length ?? 0) > 0 && (
        <p className="empty-state">Choose a channel to see what&apos;s on.</p>
      )}
      {selected && (
        <>
          <RequestFeedback error={now.error} />
          {now.data && (
            <fieldset>
              <legend>On now</legend>
              {now.data.currentItem ? (
                <dl className="facts">
                  <dt>On air</dt>
                  <dd>
                    <strong>{onAirLabel(now.data)}</strong>
                  </dd>
                  {/* A clip's own offset says nothing about the program. */}
                  {now.data.currentItem.type !== "clip" && (
                    <>
                      <dt>Position</dt>
                      <dd>
                        {now.data.currentItem.offsetMs === undefined
                          ? "Unavailable"
                          : displayDuration(now.data.currentItem.offsetMs)}
                      </dd>
                    </>
                  )}
                  <dt>Airtime</dt>
                  <dd>
                    {displayTimeRange(
                      (now.data.program ?? now.data.currentItem).startsAt,
                      (now.data.program ?? now.data.currentItem).endsAt,
                    )}
                  </dd>
                  <dt>Next program</dt>
                  <dd>
                    {now.data.nextProgram
                      ? airingLabel(now.data.nextProgram)
                      : "Nothing scheduled next"}
                  </dd>
                </dl>
              ) : (
                <p className="empty-state">{offAirWords(now.data.reason)}</p>
              )}
              <p className="secondary">
                As of {displayClockTime(now.data.evaluatedAt)}. Updates every 10
                seconds.
              </p>
            </fieldset>
          )}
          {now.data && (
            <BroadcastPanel
              broadcast={now.data.broadcast}
              clip={clipWords(now.data.currentItem)}
            />
          )}
        </>
      )}
    </>
  );
}
