import { displayCount } from "../../controls/formatting/display-count.js";
import type { MediaRoot } from "../../http/contracts/media.js";

/**
 * How many files the daily look found waiting on a root, under its last
 * scan's time. Nothing shows when none wait or no look has answered, so the
 * row never claims a root is up to date.
 */
export function RootNewFiles({ waiting }: { waiting: MediaRoot["newFiles"] }) {
  if (!waiting) return null;
  const count = waiting.newCount + waiting.changedCount;
  if (count === 0) return null;
  return (
    <small className="secondary">
      {displayCount(count)}{" "}
      {waiting.changedCount > 0 ? "new or changed" : "new"}{" "}
      {count === 1 ? "file" : "files"}
    </small>
  );
}
