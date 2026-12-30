import { useId } from "react";
import { useRowFocus } from "../../../controls/selection/use-row-focus.js";
import {
  type FoundMember,
  memberKey,
} from "../../../media-search/collection-or-item-search.js";

/**
 * The picks a dialog around the picker holds, Add shows or a bucket's
 * **Add…**, counted in the caption and listed in the order picked, which is
 * the order they are added in. It stays in sight whatever the search shows, so
 * a pick a new search hides can still be seen and removed.
 */
export function SelectedPicks({
  picks,
  onRemove,
}: {
  picks: readonly FoundMember[];
  onRemove: (pick: FoundMember) => void;
}) {
  const captionId = useId();
  const focus = useRowFocus();
  return (
    <div ref={focus.list} tabIndex={-1} className="field-group">
      <span id={captionId}>
        {picks.length === 0 ? "Selected" : `Selected (${picks.length})`}
      </span>
      {picks.length === 0 ? (
        <p className="secondary">
          Nothing selected yet. Check collections or single items above.
        </p>
      ) : (
        <ol aria-labelledby={captionId} className="member-list selected-picks">
          {picks.map((pick) => (
            <li
              key={memberKey(pick.member)}
              ref={focus.row}
              className="inline-form"
            >
              <span>
                {pick.name}{" "}
                <small className="secondary" title={pick.path}>
                  {pick.detail}
                </small>
              </span>
              <button
                type="button"
                aria-label={`Remove ${pick.name}`}
                onClick={() => onRemove(pick)}
              >
                Remove
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
