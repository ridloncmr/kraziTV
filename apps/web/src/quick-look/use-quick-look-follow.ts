import { useCallback, useEffect, useState } from "react";
import type { QuickLookReport } from "../http/contracts/quick-look.js";
import { useRefreshScope } from "../http/resources/refresh-scope.js";
import { useResource } from "../http/resources/use-resource.js";

/** Where the daily look's setting is read and saved. */
export const QUICK_LOOK_PATH = "/settings/quick-look";

/**
 * Follows the look a saved setting starts until the server says it ended, so
 * what it found shows without a reload. The shell holds it, because a look
 * outlives the Account Settings window that started it. A save and the end of
 * a look each reload the page's scope: the shell's own reads, and every open
 * window's, since a Media Library already in front would not read again by
 * itself. A failed read is tried again, never taken for the end.
 */
export function useQuickLookFollow(visible: boolean, intervalMs: number) {
  const { refresh: refreshPage } = useRefreshScope();
  const [following, setFollowing] = useState(false);
  const { data: report } = useResource<QuickLookReport>(
    QUICK_LOOK_PATH,
    visible && following,
    intervalMs,
  );
  // Runs only for a new answer, so the one that ended an earlier look, which
  // the read still holds, cannot end the next.
  useEffect(() => {
    if (!report || report.looking) return;
    setFollowing(false);
    refreshPage();
  }, [report, refreshPage]);
  /**
   * The setting was saved. The reload also drops a read of it still in
   * flight, whose answer may be from before the save.
   */
  const saved = useCallback(
    (answer: QuickLookReport) => {
      setFollowing(answer.looking);
      refreshPage();
    },
    [refreshPage],
  );
  return { following, saved };
}
