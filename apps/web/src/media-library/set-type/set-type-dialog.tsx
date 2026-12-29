import { useState } from "react";
import { CLIP_TYPE_LABELS } from "../../clip-types/clip-type-label.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type { ClipType, ClipTypeChange } from "../../http/contracts/media.js";
import { useMutation } from "../../http/resources/use-resource.js";
import {
  goneWords,
  reachWords,
  savedTypeWords,
  type TypeSubject,
} from "./set-type-messages.js";

/** The value of **Same as folder**, which the server takes as no type. */
const SAME_AS_FOLDER = "same_as_folder";

/**
 * Says what a folder, or each chosen file, is for. A folder starts at the
 * type it has now. Chosen files can differ, so they start at none and the
 * owner must pick, and only they can go back to their folder's type. The
 * server decides which files that changes; a refusal leaves the dialog open.
 * OK on a folder whose type was not changed writes nothing: that type may come
 * from a folder above, and storing it here would stop it following for good.
 */
export function SetTypeDialog({
  subject,
  onSaved,
  onClose,
}: {
  subject: TypeSubject;
  /** Called with the feedback line once the server committed the type. */
  onSaved: (feedback: string) => void;
  onClose: () => void;
}) {
  const [choice, setChoice] = useState<string>(
    subject.kind === "folder" ? subject.clipType : "",
  );
  const mutation = useMutation();
  const gone = goneWords(mutation.error);

  /** Sends the chosen type to the folder's route, or to the files' in one batch, unless a folder keeps its type. */
  function save() {
    if (subject.kind === "folder" && choice === subject.clipType)
      return onClose();
    const clipType = choice === SAME_AS_FOLDER ? null : (choice as ClipType);
    const [path, method, target] =
      subject.kind === "folder"
        ? ([
            "/media-items/folder/clip-type",
            "PUT",
            { mediaRootId: subject.mediaRootId, path: subject.path },
          ] as const)
        : ([
            "/media-items/clip-types/batch",
            "POST",
            { mediaItemIds: subject.mediaItemIds },
          ] as const);
    void mutation.run<ClipTypeChange>(
      path,
      method,
      { ...target, clipType },
      ({ changedItemCount }) =>
        onSaved(savedTypeWords(subject, clipType, changedItemCount)),
    );
  }
  return (
    <WindowDialog
      title={subject.kind === "folder" ? "What's in this folder" : "Type"}
      busy={mutation.pending}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {subject.kind === "folder" && (
          <p className="path-cell">{subject.path}</p>
        )}
        <p>{reachWords(subject)}</p>
        <fieldset disabled={mutation.pending} className="form-stack">
          <label>
            Type
            <select
              value={choice}
              onChange={(event) => setChoice(event.target.value)}
            >
              {subject.kind === "items" && (
                <>
                  <option value="" disabled>
                    Choose a type…
                  </option>
                  <option value={SAME_AS_FOLDER}>Same as folder</option>
                </>
              )}
              {Object.entries(CLIP_TYPE_LABELS).map(([type, label]) => (
                <option key={type} value={type}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <p className="secondary">
            Show covers TV episodes and movies. Commercials and the rest are not
            looked up on TMDB.
            {subject.kind === "folder" &&
              " Files kraziTV scans here later get this type too."}
          </p>
          <p className="secondary">
            Commercials, filler, and other files made for breaks are skipped on
            the air when an automatic collection picked them up by itself.
          </p>
        </fieldset>
        <RequestFeedback
          loading={mutation.pending}
          error={gone === undefined ? mutation.error : new Error(gone)}
        />
        <div className="dialog-actions">
          <button type="submit" disabled={mutation.pending || choice === ""}>
            OK
          </button>
          <button type="button" disabled={mutation.pending} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </WindowDialog>
  );
}
