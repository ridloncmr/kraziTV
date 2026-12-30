import { useEffect, useRef, useState } from "react";
import { resourcePath } from "../../../http/api-client.js";
import type {
  BreakSettings,
  ChannelBreakSettings,
} from "../../../http/contracts/break-settings.js";
import { useResource } from "../../../http/resources/use-resource.js";
import {
  forgetToldFailure,
  saveBreakSettings,
  useBreakSettingsSaves,
} from "./break-settings-saves.js";

/**
 * Reads a channel's break settings and saves each choice as it is made. The
 * choice shows at once, and nothing is locked under an owner stepping through
 * a list with the keyboard. A choice that could not be saved goes back to what
 * is stored. Closing the window does not take a choice back, and a window
 * opened before it is stored shows it too.
 */
export function useBreakSettings(channelId: string, visible: boolean) {
  const path = `${resourcePath("channels", channelId)}/break-settings`;
  const read = useResource<ChannelBreakSettings>(path, visible);
  const { saving, chosen, answer, failure } = useBreakSettingsSaves(path);
  // What the server last said, whether to a read or a write. An answer from
  // before this window opened is older than its read, so it is passed over.
  const [lastRead, setLastRead] = useState<ChannelBreakSettings>();
  const [lastAnswer, setLastAnswer] = useState(answer);
  const [stored, setStored] = useState<ChannelBreakSettings>();
  if (read.data && read.data !== lastRead) {
    setLastRead(read.data);
    setStored(read.data);
  }
  if (answer && answer !== lastAnswer) {
    setLastAnswer(answer);
    setStored(answer);
  }
  // Reads again once the saves are done, whichever window began them. It also
  // drops a read that began before a save and would answer without it.
  const { refresh } = read;
  const wasSaving = useRef(saving);
  useEffect(() => {
    if (wasSaving.current && !saving) refresh();
    wasSaving.current = saving;
  }, [saving, refresh]);
  // A failure is told only once the settings it stands under are in sight. The
  // tab stays mounted behind the others and in a minimized window, where the
  // owner sees nothing of it.
  const told = useRef<typeof failure>(undefined);
  const inSight = visible && stored !== undefined;
  useEffect(() => {
    if (inSight) told.current = failure;
  }, [inSight, failure]);
  useEffect(() => () => forgetToldFailure(path, told.current), [path]);

  return {
    settings: stored && { ...stored.settings, ...chosen },
    adsPerHourMs: stored?.adsPerHourMs,
    loading: read.loading || saving,
    readError: read.error,
    failure,
    choose: (change: Partial<BreakSettings>) =>
      void saveBreakSettings(path, change),
  };
}
