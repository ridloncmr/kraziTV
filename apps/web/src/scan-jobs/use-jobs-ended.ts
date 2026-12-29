import { useEffect, useRef } from "react";
import type { MediaRoot } from "../http/contracts/media.js";
import { anyRootJobRunning, isScanRunning } from "./scan-running.js";

/**
 * Calls `onEnded` once the last running scan or lookup has ended, for what the
 * server works out only then. It goes by which jobs have ended rather than by
 * seeing one run, so a job too short for any read to catch still counts. Keep
 * `onEnded` stable between renders.
 */
export function useJobsEnded(
  mediaRoots: readonly MediaRoot[] | undefined,
  onEnded: () => void,
): void {
  const seen = useRef<ReadonlySet<string>>(undefined);
  useEffect(() => {
    if (mediaRoots === undefined) return;
    const before = seen.current;
    // The first read only says which jobs are old news.
    if (before !== undefined && anyRootJobRunning(mediaRoots)) return;
    const ended = mediaRoots.flatMap(({ scan }) =>
      scan === null || isScanRunning(scan) ? [] : [scan.id],
    );
    seen.current = new Set(ended);
    if (before !== undefined && ended.some((id) => !before.has(id))) onEnded();
  }, [mediaRoots, onEnded]);
}
