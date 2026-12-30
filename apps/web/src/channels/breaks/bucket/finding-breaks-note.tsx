import { useState } from "react";
import { FINDING_BREAKS } from "../breaks-words.js";

/**
 * Tells the owner, once Commercials goes from empty to filled, what that
 * starts. A bucket that already held some says nothing, since its shows may
 * long be checked. The live region stays, so a screen reader hears the news.
 */
export function FindingBreaksNote({
  isEmpty,
  openBreakFinder,
}: {
  /** Whether Commercials holds nothing now. */
  isEmpty: boolean;
  openBreakFinder: () => void;
}) {
  const [wasEmpty, setWasEmpty] = useState(isEmpty);
  if (isEmpty && !wasEmpty) setWasEmpty(true);
  const isNews = wasEmpty && !isEmpty;
  return (
    <div aria-live="polite">
      {isNews && (
        <p>
          {FINDING_BREAKS}{" "}
          <button
            type="button"
            className="text-button"
            onClick={openBreakFinder}
          >
            Break Finder
          </button>
        </p>
      )}
    </div>
  );
}
