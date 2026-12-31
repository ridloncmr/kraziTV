import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import type { ProgramId } from "../../desktop/contracts.js";
import { resourcePath } from "../../http/api-client.js";
import type { ChannelBucket } from "../../http/contracts/channel-buckets.js";
import { useResource } from "../../http/resources/use-resource.js";
import type { ChannelProgramming } from "../use-channel-programming.js";
import { BREAKS_INTRO } from "./breaks-words.js";
import { BucketGroup } from "./bucket/bucket-group.js";
import {
  InfomercialFields,
  toInfomercialWindow,
} from "./infomercials/infomercial-fields.js";
import { estimateAiringsPerDay } from "./preview/ad-repetition.js";
import { NextHoursSection } from "./preview/next-hours-section.js";
import { useNextHours } from "./preview/use-next-hours.js";
import { BreakSettingsSection } from "./settings/break-settings-section.js";
import { useRefreshAfterSaves } from "./settings/break-settings-saves.js";
import { useBreakSettings } from "./settings/use-break-settings.js";

/**
 * The Breaks tab: a channel's six buckets, in the order the server lists
 * them, with when infomercials air under theirs, then the settings of the
 * breaks they fill, then what both do to the channel's next few hours. A
 * bucket saves each change as the owner makes it, and every write reads all
 * six again: only the read counts what can air, and a write that failed or was
 * never answered leaves unknown what is stored.
 */
export function BreaksTab({
  channelId,
  programming,
  visible,
  onDirtyChange,
  openProgram,
  onCommercialsChanged,
  onFolderTyped,
}: {
  channelId: string;
  /** What the programming tabs share, whose rules give way to infomercials. */
  programming: ChannelProgramming;
  visible: boolean;
  /** Reports whether a folder is still being added, so closing the window asks first. */
  onDirtyChange: (dirty: boolean) => void;
  /** Opens another program: the picker needs Media Library, and a note Break Finder. */
  openProgram: (id: ProgramId) => void;
  /** Follows every write to Commercials, whatever came of it. */
  onCommercialsChanged: () => void;
  /** Follows a folder given a type here, which changes what is left to look up. */
  onFolderTyped: () => void;
}) {
  const path = `${resourcePath("channels", channelId)}/buckets`;
  const buckets = useResource<ChannelBucket[]>(path, visible);
  const nextHours = useNextHours(channelId, buckets.data, visible);
  const breakSettings = useBreakSettings(channelId, visible);
  const { settings, saving } = breakSettings;
  // The server counts what fits between From and To.
  useRefreshAfterSaves(saving, buckets.refresh);
  // Not told from an old preview or an old list: one's ads may not be the other's.
  const isBucketListStale = buckets.loading || buckets.error !== undefined;
  const isEstimable = !nextHours.isStale && !isBucketListStale;
  return (
    <section aria-label="Breaks">
      <p className="secondary">{BREAKS_INTRO}</p>
      <RequestFeedback
        loading={buckets.loading || breakSettings.loading || saving}
        error={buckets.error}
      />
      {buckets.data?.map((contents) => (
        <BucketGroup
          key={contents.bucket}
          path={`${path}/${contents.bucket}`}
          contents={contents}
          // The server refuses a write built on an old list, so none is
          // offered while the list is read again, or when it could not be.
          stale={isBucketListStale}
          airingsPerDay={
            contents.bucket === "commercial" && isEstimable
              ? estimateAiringsPerDay(nextHours.programs ?? [], contents)
              : undefined
          }
          infomercialWindow={settings && toInfomercialWindow(settings)}
          visible={visible}
          changed={() => {
            buckets.refresh();
            nextHours.refresh();
            if (contents.bucket === "commercial") onCommercialsChanged();
          }}
          onDirtyChange={onDirtyChange}
          onFolderTyped={onFolderTyped}
          openProgram={openProgram}
        >
          {contents.bucket === "infomercial" && (
            <InfomercialFields
              contents={contents}
              breakSettings={breakSettings}
              rules={programming.rules}
              stale={isBucketListStale || saving}
              visible={visible}
            />
          )}
        </BucketGroup>
      ))}
      {/* Below the buckets, so filling the first one moves nothing in view. */}
      {buckets.data && (
        <BreakSettingsSection
          breakSettings={breakSettings}
          buckets={buckets.data}
        />
      )}
      <NextHoursSection nextHours={nextHours} />
    </section>
  );
}
