import { useEffect, useRef, type RefObject } from "react";
import type { MediaRoot } from "../../http/contracts/media.js";
import type { FollowedScan } from "./use-scan-job.js";

/**
 * Catches keyboard focus a closing progress dialog could not give back to its
 * opener: a first scan's Scan button is gone by then, and starting a scan
 * disables the root's menu, which can drop focus before the dialog opens.
 * Focus lost to the page, or left on `list` because the dialog found its
 * opener gone, goes to the scanned root's row in `list`, or to `list` itself
 * once the root is gone. It looks again when the roots listed at the close are
 * refreshed, which can remove the focused row or button, and never after that.
 * `paused` waits out a dialog opened from the closing one.
 */
export function useReturnToRoot(
  list: RefObject<HTMLElement | null>,
  followed: FollowedScan | null,
  roots: MediaRoot[] | undefined,
  paused: boolean,
) {
  const pending = useRef<{ rootId: string; closedOn?: MediaRoot[] }>(null);
  useEffect(() => {
    if (followed) {
      pending.current = { rootId: followed.status.rootId };
      return;
    }
    if (!pending.current || paused) return;
    const { rootId, closedOn } = pending.current;
    pending.current =
      closedOn && closedOn !== roots ? null : { rootId, closedOn: roots };
    const focused = document.activeElement;
    if (focused !== document.body && focused !== list.current) return;
    const row = list.current?.querySelector<HTMLElement>(
      `[data-media-root="${rootId}"] .row-menu-trigger`,
    );
    (row ?? list.current)?.focus();
  }, [list, followed, roots, paused]);
}
