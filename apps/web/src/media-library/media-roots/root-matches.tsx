import { displayCount } from "../../controls/formatting/display-count.js";
import type { MediaRoot } from "../../http/contracts/media.js";

/**
 * A root's match counts in a few words: how many of its shows are matched,
 * then what still needs the owner or a lookup, shown only when there is some.
 * Clips and infomercials are never matched, so counting them would read as
 * lost matches. A root with no media, or none that is a show, says so instead
 * of "0 of 0 matched".
 */
export function RootMatches({
  counts,
  scanned,
}: {
  counts: MediaRoot["matchCounts"];
  scanned: boolean;
}) {
  if (counts.items === 0)
    return <>{scanned ? "No media found" : "Scan to find media"}</>;
  if (counts.shows === 0) return <>No shows to match</>;
  return (
    <>
      {displayCount(counts.matched)} of {displayCount(counts.shows)} matched
      {counts.needsChoice > 0 && (
        <small className="secondary">
          {displayCount(counts.needsChoice)} need your choice
        </small>
      )}
      {counts.notLookedUp > 0 && (
        <small className="secondary">
          {displayCount(counts.notLookedUp)} not looked up
        </small>
      )}
      {counts.failedLookups > 0 && (
        <small className="secondary">
          {displayCount(counts.failedLookups)} failed{" "}
          {counts.failedLookups === 1 ? "lookup" : "lookups"}
        </small>
      )}
    </>
  );
}
