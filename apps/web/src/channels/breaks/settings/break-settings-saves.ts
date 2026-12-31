import { useEffect, useRef, useSyncExternalStore } from "react";
import { apiRequest, resourcePath } from "../../../http/api-client.js";
import type {
  BreakSettings,
  ChannelBreakSettings,
} from "../../../http/contracts/break-settings.js";
import { toError } from "../../../http/to-error.js";

/** Where the saves of one channel's break settings stand. */
interface BreakSettingsSaves {
  saving: boolean;
  /** What the owner chose that is not yet known to be stored. */
  chosen: Partial<BreakSettings>;
  /** Those of the choices that no save has taken up yet. */
  waiting?: Partial<BreakSettings> | undefined;
  /** What the server answered the last save that worked. */
  answer?: ChannelBreakSettings | undefined;
  /** Why the last save failed, and the choices it would have stored. */
  failure?: { error: Error; changes: Partial<BreakSettings> } | undefined;
}

const NONE: BreakSettingsSaves = { saving: false, chosen: {} };
const savesByPath = new Map<string, BreakSettingsSaves>();
const listeners = new Set<() => void>();

/** Every step replaces the channel's record, so a window sees each as a change. */
function update(path: string, change: Partial<BreakSettingsSaves>): void {
  savesByPath.set(path, { ...savesOf(path), ...change });
  for (const listener of listeners) listener();
}

/** A channel nothing was chosen for shares one record, so reading it is never a change. */
function savesOf(path: string): BreakSettingsSaves {
  return savesByPath.get(path) ?? NONE;
}

/** Subscribers are windows; the saves go on without any. */
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Where a channel's break settings are read and saved, which also names its saves. */
export function breakSettingsPath(channelId: string): string {
  return `${resourcePath("channels", channelId)}/break-settings`;
}

/** Follows the saves of the break settings at `path`, whichever window began them. */
export function useBreakSettingsSaves(path: string): BreakSettingsSaves {
  return useSyncExternalStore(subscribe, () => savesOf(path));
}

/**
 * Calls `refresh` once the saves are done, whichever window began them, for a
 * read whose answer they change. It also drops a read that began before a save
 * and would answer without it.
 */
export function useRefreshAfterSaves(
  saving: boolean,
  refresh: () => void,
): void {
  const wasSaving = useRef(saving);
  useEffect(() => {
    if (wasSaving.current && !saving) refresh();
    wasSaving.current = saving;
  }, [saving, refresh]);
}

/**
 * Saves what changed, and nothing else, so a choice made in another browser
 * stands. A channel's saves go one at a time and belong to no window: a choice
 * made in a reopened window waits behind those of the closed one, so an older
 * choice can never be stored last. A failed save is tried again only with a
 * choice that was waiting behind it; what fails last is what the owner is told.
 */
export async function saveBreakSettings(
  path: string,
  change: Partial<BreakSettings>,
): Promise<void> {
  const { saving, chosen, waiting } = savesOf(path);
  update(path, {
    saving: true,
    chosen: { ...chosen, ...change },
    waiting: { ...waiting, ...change },
    failure: undefined,
  });
  if (saving) return;
  let failure: BreakSettingsSaves["failure"];
  for (
    let next = savesOf(path).waiting;
    next !== undefined;
    next = savesOf(path).waiting
  ) {
    const changes: Partial<BreakSettings> = { ...failure?.changes, ...next };
    update(path, { waiting: undefined });
    try {
      const answer = await apiRequest<ChannelBreakSettings>(path, {
        method: "PATCH",
        body: changes,
      });
      failure = undefined;
      update(path, { answer });
    } catch (wrong) {
      failure = { error: toError(wrong), changes };
    }
  }
  update(path, { saving: false, chosen: {}, failure });
}

/**
 * Drops the failure a closing window told. One it never told, because it came
 * after the window closed or while the tab was out of sight, is kept for the
 * next window to tell.
 */
export function forgetToldFailure(
  path: string,
  told: BreakSettingsSaves["failure"],
): void {
  if (told && savesOf(path).failure === told) savesByPath.delete(path);
}
