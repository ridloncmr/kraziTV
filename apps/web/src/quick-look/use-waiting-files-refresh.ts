import { useEffect, useRef } from "react";
import type { MediaRoot } from "../http/contracts/media.js";
import { useRefreshScope } from "../http/resources/refresh-scope.js";
import { anyRootJobRunning } from "../scan-jobs/scan-running.js";

/**
 * Reloads every open window when the shell reads different waiting counts, so
 * a Media Library already in front shows a count as soon as the tray can
 * announce it. A look stores each root's count as it goes and one dead drive
 * can hold its end back for many minutes, so its end is too late. Counts are
 * left alone while a job runs, as the tray leaves them, and compared once it
 * ends.
 */
export function useWaitingFilesRefresh(
  mediaRoots: readonly MediaRoot[] | undefined,
): void {
  const { refresh } = useRefreshScope();
  const counts =
    mediaRoots === undefined || anyRootJobRunning(mediaRoots)
      ? undefined
      : JSON.stringify(
          mediaRoots.map(({ id, newFiles }) => [
            id,
            newFiles?.newCount,
            newFiles?.changedCount,
          ]),
        );
  const seen = useRef<string>(undefined);
  useEffect(() => {
    if (counts === undefined || counts === seen.current) return;
    // The first answer is news to nobody: windows open after it.
    const first = seen.current === undefined;
    seen.current = counts;
    if (!first) refresh();
  }, [counts, refresh]);
}
