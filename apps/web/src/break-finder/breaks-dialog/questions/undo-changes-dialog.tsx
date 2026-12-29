import { WindowDialog } from "../../../controls/dialogs/window-dialog.js";
import { UNDO_WARNING } from "../breaks-dialog-words.js";

/** Asks before every change the owner made to a file's breaks is lost. */
export function UndoChangesDialog({
  onUndo,
  onClose,
}: {
  onUndo: () => void;
  onClose: () => void;
}) {
  return (
    <WindowDialog title="Undo my changes" onClose={onClose}>
      <p>{UNDO_WARNING}</p>
      <div className="dialog-actions">
        <button
          onClick={() => {
            onClose();
            onUndo();
          }}
        >
          Undo my changes
        </button>
        <button onClick={onClose}>Keep my changes</button>
      </div>
    </WindowDialog>
  );
}
