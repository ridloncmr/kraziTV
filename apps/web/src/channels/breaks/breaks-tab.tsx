import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { resourcePath } from "../../http/api-client.js";
import type { ChannelBucket } from "../../http/contracts/channel-buckets.js";
import { useResource } from "../../http/resources/use-resource.js";
import { BREAKS_INTRO } from "./breaks-words.js";
import { BucketGroup } from "./bucket-group.js";

/**
 * The Breaks tab: a channel's six buckets, in the order the server lists
 * them. A bucket saves each change as the owner makes it, and every accepted
 * write reads all six again, because only the read counts what can air.
 */
export function BreaksTab({
  channelId,
  visible,
}: {
  channelId: string;
  visible: boolean;
}) {
  const path = `${resourcePath("channels", channelId)}/buckets`;
  const buckets = useResource<ChannelBucket[]>(path, visible);
  return (
    <section aria-label="Breaks">
      <p className="secondary">{BREAKS_INTRO}</p>
      <RequestFeedback loading={buckets.loading} error={buckets.error} />
      {buckets.data?.map((contents) => (
        <BucketGroup
          key={contents.bucket}
          path={`${path}/${contents.bucket}`}
          contents={contents}
          // A write replaces the whole bucket, so one built on a list that is
          // being read again, or could not be, would bring back what just left.
          stale={buckets.loading || buckets.error !== undefined}
          changed={buckets.refresh}
        />
      ))}
    </section>
  );
}
