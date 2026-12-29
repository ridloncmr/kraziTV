import { useState } from "react";
import { CheckboxOption } from "../../controls/checkbox-option/checkbox-option.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type {
  AskedFiles,
  AskedFilesCount,
} from "../../http/contracts/break-scan.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import { WHAT_TO_EXPECT } from "../break-finder-words.js";
import {
  askingError,
  CHAPTER_MARKS_LABEL,
  chapterMarkWords,
  CHECK_LIBRARY_LABEL,
  FIND_BREAKS_LABEL,
  leftToCheckWords,
} from "./find-breaks-words.js";

/**
 * Asks before a media root, a folder, a collection, or the whole library is checked for
 * breaks, since that can take days. The tick box is this dialog's own state and
 * is stored nowhere, so it starts unticked every time. The server counts the
 * files, and nothing can be asked for before it has.
 */
export function FindBreaksDialog({
  files,
  name,
  onAsked,
  onClose,
}: {
  files: Exclude<AskedFiles, { kind: "items" }>;
  /** The media root's or folder's path, or the collection's name; the whole library has none. */
  name?: string;
  /** Called with how many files the server took, once it has. */
  onAsked: (fileCount: number) => void;
  onClose: () => void;
}) {
  const [includesChapterMarks, setIncludesChapterMarks] = useState(false);
  const preview = useResource<AskedFilesCount>(
    "/break-scan/requests/preview",
    true,
    0,
    files,
  );
  // The server's work goes on without this window, so closing it right after
  // a press must not take the press back.
  const mutation = useMutation({ outlivesClose: true });
  const count = preview.data;
  const couldNotCount = preview.error !== undefined && !preview.loading;
  const askedCount = count
    ? count.fileCount + (includesChapterMarks ? count.chapterMarkFileCount : 0)
    : 0;
  const label =
    files.kind === "library" ? CHECK_LIBRARY_LABEL : FIND_BREAKS_LABEL;

  /** Asks for the files, with the box as it is ticked now. */
  function ask() {
    void mutation.run<{ fileCount: number }>(
      "/break-scan/requests",
      "POST",
      { ...files, includesChapterMarks },
      ({ fileCount }) => onAsked(fileCount),
    );
  }
  return (
    <WindowDialog title={label} busy={mutation.pending} onClose={onClose}>
      <p>
        Look for places for commercials in{" "}
        {name === undefined ? (
          "every show and movie in your library"
        ) : (
          <strong className="path-cell">{name}</strong>
        )}
        ? Files already checked are not checked again.
      </p>
      {count && <p>{leftToCheckWords(count)}</p>}
      <fieldset disabled={mutation.pending} className="form-stack">
        <CheckboxOption
          label={CHAPTER_MARKS_LABEL}
          description={
            count
              ? chapterMarkWords(count)
              : !couldNotCount && "Counting files…"
          }
          checked={includesChapterMarks}
          onChange={setIncludesChapterMarks}
        />
      </fieldset>
      <p className="secondary">{WHAT_TO_EXPECT}</p>
      <RequestFeedback
        loading={preview.loading || mutation.pending}
        error={askingError(mutation.error ?? preview.error)}
      />
      <div className="dialog-actions">
        <button disabled={askedCount === 0 || mutation.pending} onClick={ask}>
          {label}
        </button>
        <button disabled={mutation.pending} onClick={onClose}>
          Cancel
        </button>
      </div>
    </WindowDialog>
  );
}
