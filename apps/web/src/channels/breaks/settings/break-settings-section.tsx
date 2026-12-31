import type {
  Bucket,
  ChannelBucket,
} from "../../../http/contracts/channel-buckets.js";
import { BREAK_SETTINGS, WILL_NOT_LINE_UP } from "../breaks-words.js";
import { BreakSettingsFields } from "./break-settings-fields.js";
import type { BreakSettingsForm } from "./use-break-settings.js";

/**
 * Offers the break settings once something can fill a break's time. A channel
 * with only clips too short for that is told what they cannot do instead, and
 * one with none of either is told nothing.
 */
export function BreakSettingsSection({
  breakSettings,
  buckets,
}: {
  breakSettings: BreakSettingsForm;
  buckets: readonly ChannelBucket[];
}) {
  const holds = (...kinds: Bucket[]) =>
    buckets.some(
      ({ bucket, members }) => kinds.includes(bucket) && members.length > 0,
    );
  if (holds("commercial", "filler")) {
    return (
      <BreakSettingsFields
        breakSettings={breakSettings}
        hasCommercials={holds("commercial")}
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
