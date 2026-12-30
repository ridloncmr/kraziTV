import type {
  Bucket,
  ChannelBucket,
} from "../../../http/contracts/channel-buckets.js";
import { BREAK_SETTINGS, WILL_NOT_LINE_UP } from "../breaks-words.js";
import { BreakSettingsFields } from "./break-settings-fields.js";

/**
 * Offers the break settings once something can fill a break's time. A channel
 * with only clips too short for that is told what they cannot do instead, and
 * one with none of either is told nothing.
 */
export function BreakSettingsSection({
  channelId,
  buckets,
  visible,
}: {
  channelId: string;
  buckets: readonly ChannelBucket[];
  visible: boolean;
}) {
  const holds = (...kinds: Bucket[]) =>
    buckets.some(
      ({ bucket, members }) => kinds.includes(bucket) && members.length > 0,
    );
  if (holds("commercial", "filler")) {
    return (
      <BreakSettingsFields
        channelId={channelId}
        hasCommercials={holds("commercial")}
        visible={visible}
      />
    );
  }
  return holds("promo", "bumper", "station_id") ? (
    <fieldset>
      <legend>{BREAK_SETTINGS}</legend>
      <p className="secondary">{WILL_NOT_LINE_UP}</p>
    </fieldset>
  ) : null;
}
