import type { MediaRoot } from "../../http/contracts/media.js";
import {
  waitingCount,
  waitingFilesLabel,
} from "../../quick-look/waiting-files.js";

/**
 * How many files the daily look found waiting on a root, under its last
 * scan's time. Nothing shows when none wait or no look has answered, so the
 * row never claims a root is up to date.
 */
export function RootNewFiles({ waiting }: { waiting: MediaRoot["newFiles"] }) {
  if (!waiting || waitingCount(waiting) === 0) return null;
  return <small className="secondary">{waitingFilesLabel(waiting)}</small>;
}
