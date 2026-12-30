import { CLIP_TYPE_LABELS } from "../../clip-types/clip-type-label.js";
import { displayDuration } from "../../controls/formatting/display-duration.js";
import { fileName } from "../../controls/formatting/file-name.js";
import { MixedCheckbox } from "../../controls/mixed-checkbox/mixed-checkbox.js";
import type { useRangeToggle } from "../../controls/selection/use-range-toggle.js";
import type { SuggestionGroup } from "../../http/contracts/clip-type-suggestions.js";
import { evidenceWords, groupFilesWords } from "./suggestion-words.js";

/**
 * One group of suggestions: a row that says the type and why, with a tick for
 * the whole group, then a row per file on this page.
 */
export function SuggestionGroupRows({
  group,
  tickedCount,
  isTicked,
  range,
  onTickGroup,
}: {
  group: SuggestionGroup;
  /** How many of the group's files are ticked, on every page. */
  tickedCount: number;
  isTicked: (mediaItemId: string) => boolean;
  /** Ticks files, with Shift reaching across the page's groups. */
  range: ReturnType<typeof useRangeToggle>;
  onTickGroup: (on: boolean) => void;
}) {
  const type = CLIP_TYPE_LABELS[group.clipType];
  return (
    <tbody>
      <tr>
        <th>
          <MixedCheckbox
            aria-label={`Select all: ${type}, ${group.folder}`}
            count={tickedCount}
            total={group.fileCount}
            onChange={() => onTickGroup(tickedCount < group.fileCount)}
          />
        </th>
        <th colSpan={2} scope="rowgroup" className="suggestion-group">
          <strong>{type}</strong> ({groupFilesWords(group)})
          <span className="secondary">{evidenceWords(group)}</span>
          <span className="secondary">{group.folder}</span>
        </th>
      </tr>
      {group.files.map(({ mediaItemId, title, path, durationMs }) => {
        const ticked = isTicked(mediaItemId);
        return (
          <tr
            key={mediaItemId}
            className={`clickable-row${ticked ? " selected-row" : ""}`}
            {...range.row(mediaItemId)}
          >
            <td>
              <input
                type="checkbox"
                aria-label={`Select ${title}`}
                checked={ticked}
                onChange={range.checkbox(mediaItemId)}
              />
            </td>
            <td>
              {title}
              <small className="secondary path-cell">{fileName(path)}</small>
            </td>
            <td>{displayDuration(durationMs)}</td>
          </tr>
        );
      })}
    </tbody>
  );
}
