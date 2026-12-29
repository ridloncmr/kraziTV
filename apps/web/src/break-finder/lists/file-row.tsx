import type { Ref } from "react";
import { displayDuration } from "../../controls/formatting/display-duration.js";
import { fileName } from "../../controls/formatting/file-name.js";
import { rowClickProps } from "../../controls/selection/row-click.js";
import type {
  BreakFileList,
  ListedBreakFile,
} from "../../http/contracts/break-scan.js";
import {
  actionLabel,
  airingWords,
  breaksWords,
  checkedWords,
  failureWords,
  fileNotes,
  OPEN_HINT,
} from "../break-finder-words.js";

/** How a row's button asks for its file: a check of it by itself, or an earlier turn. */
export type FileAction = "next" | "now" | "again" | "retry";

/** One file of a list, with what that list says of it and what can be done. */
export function FileRow({
  ref,
  list,
  file,
  isPaused,
  isAsked,
  onAsk,
  onOpen,
}: {
  ref: Ref<HTMLTableRowElement>;
  list: BreakFileList;
  file: ListedBreakFile;
  isPaused: boolean;
  /** Whether its button was the last one pressed, so it may be about to move. */
  isAsked: boolean;
  onAsk: (how: FileAction) => void;
  /** Shows the file's breaks. */
  onOpen: () => void;
}) {
  const { mediaItem } = file;
  const actions = actionsFor(list, file, isPaused);
  return (
    <tr
      ref={ref}
      className={`clickable-row${isAsked ? " break-file-asked" : ""}`}
      {...rowClickProps(onOpen)}
    >
      <td className="break-file-name">
        <button className="text-button" title={OPEN_HINT} onClick={onOpen}>
          {mediaItem.title}
        </button>
        <small className="secondary" title={mediaItem.path}>
          {fileName(mediaItem.path)}
        </small>
        {fileNotes(list, file).map((note) => (
          <small key={note} className="secondary warning-label">
            {note}
          </small>
        ))}
      </td>
      {list === "checking" && (
        <td className="break-file-time">{displayDuration(file.runningMs)}</td>
      )}
      {list === "up_next" && <td>{airingWords(file.nextAiring)}</td>}
      {list === "checked" && (
        <>
          <td>{breaksWords(file)}</td>
          <td title={file.failureReason ?? undefined}>{checkedWords(file)}</td>
        </>
      )}
      {list === "failed" && (
        <td title={file.failureReason ?? undefined}>{failureWords(file)}</td>
      )}
      {list !== "checking" && (
        <td className="narrow-column">
          <div className="row-actions">
            {actions.map((how) => (
              <button
                key={how}
                aria-label={`${actionLabel(how)}: ${mediaItem.title}`}
                onClick={() => onAsk(how)}
              >
                {actionLabel(how)}
              </button>
            ))}
          </div>
        </td>
      )}
    </tr>
  );
}

/**
 * What can be done about a file. A pause holds up a file that was only moved,
 * so checking it by itself is offered beside that. Asking again cannot help a
 * file replaced since the last media scan. In every other list, whether the
 * file as it is now was checked decides, since a file kept there for its
 * chapter marks or the owner's changes may never have been.
 */
function actionsFor(
  list: BreakFileList,
  { failureKind, isChecked }: ListedBreakFile,
  isPaused: boolean,
): FileAction[] {
  if (list === "up_next") return isPaused ? ["next", "now"] : ["next"];
  if (failureKind === "file_changed") return [];
  if (list === "failed") return ["retry"];
  return [isChecked ? "again" : "now"];
}
