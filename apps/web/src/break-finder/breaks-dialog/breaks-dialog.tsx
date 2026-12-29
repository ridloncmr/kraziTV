import { useRef } from "react";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type { MediaItem } from "../../http/contracts/media.js";
import { DIALOG_TITLE } from "./breaks-dialog-words.js";
import { FileBreaks, type OpenFile } from "./file-breaks.js";
import { useFocusKept } from "./use-focus-kept.js";

/**
 * Shows where a file's breaks are and lets the owner correct them, whether or
 * not the file was checked. Opened from a list, it steps through that list, so
 * a season is reviewed without coming back for each episode. A file is left only
 * once what the owner asked for is stored: one that could not be stays open and
 * says so, and one opened again never shows a break still on its way elsewhere.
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
  const file = useRef<OpenFile>(null);
  /** Goes on to `next` unless something asked of the open file was not done. */
  async function leave(next: () => void) {
    if ((await file.current?.finish()) ?? true) next();
  }
  const close = () => void leave(onClose);
  return (
    <WindowDialog title={DIALOG_TITLE} onClose={close}>
      <FileBreaks key={item.id} ref={file} item={item} visible={visible} />
      {steps?.error && <RequestFeedback error={steps.error} />}
      <div className="dialog-actions">
        {steps && (
          <>
            <button
              disabled={!steps.hasPrevious}
              onClick={() => void leave(() => steps.step(-1))}
            >
              Previous file
            </button>
            <button
              disabled={!steps.hasNext}
              onClick={() => void leave(() => steps.step(1))}
            >
              Next file
            </button>
          </>
        )}
        <button onClick={close}>Close</button>
      </div>
    </WindowDialog>
  );
}
