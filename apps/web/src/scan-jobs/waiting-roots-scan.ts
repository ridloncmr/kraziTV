import type { MediaRoot } from "../http/contracts/media.js";
import { startNewFilesScan } from "./root-scan.js";

/**
 * Starts a new-files scan on each of `roots`, as the tray's **Scan new files**
 * does. A root that refuses, such as one already being scanned, never holds
 * back the others, and the tray offers it again while its files still wait.
 * The requests are no window's to cancel, because the jobs belong to the
 * library; `onAnswered` runs once the server has answered them all, so the
 * shell re-reads the roots that now carry the jobs.
 */
export async function scanWaitingRoots(
  roots: readonly MediaRoot[],
  onAnswered: () => void,
): Promise<void> {
  await Promise.allSettled(roots.map((root) => startNewFilesScan(root.id)));
  onAnswered();
}
