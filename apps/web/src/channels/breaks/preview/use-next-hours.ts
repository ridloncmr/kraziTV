import { useEffect, useRef } from "react";
import { resourcePath } from "../../../http/api-client.js";
import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import type { ProgrammingPreview } from "../../../http/contracts/programming.js";
import { useResource } from "../../../http/resources/use-resource.js";
import {
  breakSettingsPath,
  useBreakSettingsSaves,
} from "../settings/break-settings-saves.js";

// The most the server lists, so turns of one short show still fill the hours
// and an estimate of a day rests on as much of one as it can.
const TURNS = 50;

/**
 * Reads what the channel's next programs and their breaks would be, from the
 * preview the Preview tab reads. Nothing is asked for while no bucket holds a
 * clip that can air, since no show has a break then. Call `refresh` after a
 * bucket changes; a saved setting is followed here, whichever window saved it,
 * because what a read answers before that save is out of date.
 */
export function useNextHours(
  channelId: string,
  buckets: readonly ChannelBucket[] | undefined,
  visible: boolean,
) {
  // An infomercial is a program of its own, never part of a break.
  const canAirBreaks =
    buckets?.some(
      ({ bucket, clipCount }) => bucket !== "infomercial" && clipCount > 0,
    ) ?? false;
  const { data, error, loading, refresh } = useResource<ProgrammingPreview>(
    canAirBreaks
      ? `${resourcePath("channels", channelId)}/programming-preview?turns=${TURNS}`
      : null,
    visible,
  );
  const { saving } = useBreakSettingsSaves(breakSettingsPath(channelId));
  const wasSaving = useRef(saving);
  useEffect(() => {
    if (wasSaving.current && !saving) refresh();
    wasSaving.current = saving;
  }, [saving, refresh]);
  return {
    canAirBreaks,
    // What an earlier read answered says nothing once a later one failed.
    programs: error ? undefined : data?.turns.flatMap((turn) => turn.programs),
    /** Where the preview begins, which a Special can put before the first program. */
    startsAt: data?.startsAt,
    error,
    isStale: loading || saving,
    refresh,
  };
}

/** What `useNextHours` reads, for the section that shows it. */
export type NextHours = ReturnType<typeof useNextHours>;
