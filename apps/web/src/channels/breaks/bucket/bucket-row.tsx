import type { Ref } from "react";
import { filesWords } from "../../../controls/formatting/files-words.js";
import { RowMenu } from "../../../controls/popups/row-menu.js";
import type { ListedBucketMember } from "../../../http/contracts/channel-buckets.js";
import {
  leftOutWords,
  memberKindWords,
  tooLongWords,
} from "../breaks-words.js";
import { hoursWords } from "../hours/hours-words.js";

/** One thing a bucket holds: how much of it can air, why the rest cannot, its hours, and its menu. */
export function BucketRow({
  ref,
  member,
  bucketLabel,
  locked,
  onSetHours,
  onRemove,
}: {
  ref: Ref<HTMLTableRowElement>;
  member: ListedBucketMember;
  /** The bucket's name, which tells apart the menus of one thing in two buckets. */
  bucketLabel: string;
  /** Whether nothing may be changed now, because a write is under way or the list may be old. */
  locked: boolean;
  onSetHours: () => void;
  onRemove: () => void;
}) {
  const { clipCount, tooLongForWindowCount = 0 } = member;
  const leftOut = [leftOutWords(member), tooLongWords(member)];
  return (
    <tr ref={ref}>
      <td className="path-cell">
        {member.name}
        {/* Under the name, since a column would push the menu out of a narrow window. */}
        {member.hours && (
          <div className="secondary">{hoursWords(member.hours)}</div>
        )}
        {leftOut.map(
          (words) =>
            words && (
              <div key={words} className="warning-label">
                {words}
              </div>
            ),
        )}
      </td>
      <td className="narrow-column">{memberKindWords(member)}</td>
      <td className="narrow-column">
        {filesWords(clipCount - tooLongForWindowCount)}
      </td>
      <td className="narrow-column">
        <RowMenu
          label={`Actions for ${member.name} in ${bucketLabel}`}
          items={[
            { label: "Hours…", disabled: locked, onSelect: onSetHours },
            { label: "Remove", disabled: locked, onSelect: onRemove },
          ]}
        />
      </td>
    </tr>
  );
}
