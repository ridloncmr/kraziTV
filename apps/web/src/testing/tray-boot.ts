import type { BreakScanStatus } from "../http/contracts/break-scan.js";
import type { Recommendation } from "../http/contracts/collections.js";
import type { MediaRoot } from "../http/contracts/media.js";
import { vi } from "vitest";
import { bootDesktop, renderDesktopShell } from "./auth-fixtures.js";
import { BrowserApi } from "./browser-api.js";
import { elapse } from "./fake-time.js";
import { idleRoot } from "./scan-fixtures.js";

/**
 * A settled library for `bootTray`: a key set, no job running, and nothing
 * left to look up, the one time the shell reads recommendations.
 */
export const SETTLED_LIBRARY = { configured: true, roots: [idleRoot("a")] };

/** What the server reports to the tray reminders as the desktop starts. */
interface TrayServer {
  /** Whether a TMDB key is set. */
  configured: boolean;
  roots: readonly MediaRoot[];
  /** Left out, reading the collection recommendations fails. */
  recommendations?: readonly Recommendation[];
  /** Left out, reading how finding breaks goes fails. */
  breakScan?: BreakScanStatus;
}

/** Scripts every reply the tray reminders read. */
function scriptTray(
  api: BrowserApi,
  { configured, roots, recommendations, breakScan }: TrayServer,
) {
  api.reply("/metadata/tmdb-key", { configured });
  api.reply("/media-roots", roots);
  if (recommendations)
    api.reply("/media-collections/recommendations", recommendations);
  if (breakScan) api.reply("/break-scan", breakScan);
}

/**
 * Boots the desktop on `server`. Returns once the shell has asked for the
 * roots, which it asks for after the key.
 */
export async function bootTray(server: TrayServer) {
  return bootDesktop(undefined, (scripted) => scriptTray(scripted, server));
}

/**
 * Renders the desktop shell on `server` under fake timers and returns once
 * its reads and their effects have finished, so a test can assert that a
 * balloon did or did not open by itself. The icon alone cannot tell it: a
 * balloon opens in an effect after the icon's render, and a wait for the
 * icon may end between the two. The caller's cleanup restores real timers.
 * It returns the API, so a test can change what the server says next.
 */
export async function settleTray(server: TrayServer) {
  vi.useFakeTimers();
  const api = new BrowserApi();
  api.reply("/health", { status: "ok" });
  scriptTray(api, server);
  renderDesktopShell(api);
  await elapse(0);
  return api;
}
