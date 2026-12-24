import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { resourcePath } from "../../http/api-client.js";
import type {
  BroadcastProfile,
  Channel,
} from "../../http/contracts/channels.js";
import { useResource } from "../../http/resources/use-resource.js";
import { useVideoEncoder } from "../../video-encoder/use-video-encoder.js";
import { BroadcastForm } from "./broadcast-form.js";

/**
 * The Broadcast tab: reads the channel's broadcast profile, then hands it to
 * the form once. A later read never replaces the form's fields, so coming
 * back to the window cannot undo an edit. What the video encoder can do is
 * live beside them; the form never waits for it.
 */
export function BroadcastTab({
  channel,
  visible,
  onDirtyChange,
}: {
  channel: Channel;
  visible: boolean;
  /** Reports whether the fields hold edits not yet applied. */
  onDirtyChange: (dirty: boolean) => void;
}) {
  const path = `${resourcePath("channels", channel.id)}/broadcast-profile`;
  const profile = useResource<BroadcastProfile>(path, visible);
  const encoder = useVideoEncoder(visible);
  if (!profile.data) {
    return <RequestFeedback loading={profile.loading} error={profile.error} />;
  }
  return (
    <BroadcastForm
      channel={channel}
      path={path}
      profile={profile.data}
      encoder={encoder.data}
      onDirtyChange={onDirtyChange}
    />
  );
}
