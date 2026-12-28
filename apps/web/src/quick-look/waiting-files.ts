import { displayCount } from "../controls/formatting/display-count.js";
import type { MediaRoot } from "../http/contracts/media.js";

/** What waits on one root or several, added up. */
type WaitingFiles = Pick<
  NonNullable<MediaRoot["newFiles"]>,
  "newCount" | "changedCount"
>;

/** How many files wait for a scan; a root no look has answered for has none to show. */
export function waitingCount(waiting: WaitingFiles | null): number {
  return waiting ? waiting.newCount + waiting.changedCount : 0;
}

/**
 * Names the files waiting, such as "12 new files". Media Library's rows and
 * the tray share it, so both say the same of the same files. One changed file
 * is enough to say "new or changed", since the count covers both.
 */
export function waitingFilesLabel(waiting: WaitingFiles): string {
  const count = waitingCount(waiting);
  return `${displayCount(count)} ${
    waiting.changedCount > 0 ? "new or changed" : "new"
  } ${count === 1 ? "file" : "files"}`;
}
