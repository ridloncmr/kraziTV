import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type { MediaItem } from "../../http/contracts/media.js";
import { DIALOG_TITLE } from "./breaks-dialog-words.js";
import { FileBreaks } from "./file-breaks.js";
import { useFocusKept } from "./use-focus-kept.js";

/**
 * Shows where a file's breaks are and lets the owner correct them, whether or
 * not the file was checked. Opened from a list, it steps through that list, so
 * a season is reviewed without coming back for each episode.
 */
export function BreaksDialog({
  item,
  visible,
  steps,
  onClose,
}: {
  item: MediaItem;
  /** False while the window is minimized or the page hidden, which stops polling. */
  visible: boolean;
  /** The list it was opened from, when it was. */
  steps?: {
    step: (by: -1 | 1) => void;
    hasPrevious: boolean;
    hasNext: boolean;
    error?: Error;
  };
  onClose: () => void;
}) {
  useFocusKept();
  return (
    <WindowDialog title={DIALOG_TITLE} onClose={onClose}>
      <FileBreaks key={item.id} item={item} visible={visible} />
      {steps?.error && <RequestFeedback error={steps.error} />}
      <div className="dialog-actions">
        {steps && (
          <>
            <button
              disabled={!steps.hasPrevious}
              onClick={() => steps.step(-1)}
            >
              Previous file
            </button>
            <button disabled={!steps.hasNext} onClick={() => steps.step(1)}>
              Next file
            </button>
          </>
        )}
        <button onClick={onClose}>Close</button>
      </div>
    </WindowDialog>
  );
}
