import { useRef, useState } from "react";
import { resourcePath } from "../../../http/api-client.js";
import type {
  BreakSettings,
  ChannelBreakSettings,
} from "../../../http/contracts/break-settings.js";
import {
  useMutation,
  useResource,
} from "../../../http/resources/use-resource.js";

/**
 * Reads a channel's break settings and saves each choice as it is made. The
 * choice shows at once. One made while another is being saved waits its turn,
 * so an older answer can never put an older choice back, and nothing is locked
 * under an owner stepping through a list with the keyboard. A choice that
 * could not be saved goes back to what is stored. Closing the window does not
 * take a choice back.
 */
export function useBreakSettings(channelId: string, visible: boolean) {
  const path = `${resourcePath("channels", channelId)}/break-settings`;
  const read = useResource<ChannelBreakSettings>(path, visible);
  const { run, pending, error } = useMutation({ outlivesClose: true });
  // What the server last said, whether to a read or a write.
  const [lastRead, setLastRead] = useState<ChannelBreakSettings>();
  const [stored, setStored] = useState<ChannelBreakSettings>();
  if (read.data && read.data !== lastRead) {
    setLastRead(read.data);
    setStored(read.data);
  }
  // What the owner chose that is not yet known to be stored.
  const [chosen, setChosen] = useState<Partial<BreakSettings>>({});
  const saving = useRef(false);
  const waiting = useRef<Partial<BreakSettings>>(undefined);

  /**
   * Saves what changed, and nothing else, so a choice made in another browser
   * stands. A failed save is tried again only with a choice that was waiting
   * behind it; what fails last is what the owner is told.
   */
  async function choose(change: Partial<BreakSettings>): Promise<void> {
    setChosen((current) => ({ ...current, ...change }));
    waiting.current = { ...waiting.current, ...change };
    if (saving.current) return;
    saving.current = true;
    let unsaved: Partial<BreakSettings> = {};
    while (waiting.current) {
      const changes: Partial<BreakSettings> = {
        ...unsaved,
        ...waiting.current,
      };
      waiting.current = undefined;
      const wrong = await run(path, "PATCH", changes, setStored);
      unsaved = wrong ? changes : {};
    }
    saving.current = false;
    setChosen({});
    // Also drops a read that began before the save and would answer without it.
    read.refresh();
  }

  return {
    settings: stored && { ...stored.settings, ...chosen },
    adsPerHourMs: stored?.adsPerHourMs,
    loading: read.loading || pending,
    readError: read.error,
    saveError: error,
    choose,
  };
}
