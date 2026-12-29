import { useRef, useState } from "react";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type { MediaItem } from "../../http/contracts/media.js";
import {
  DIALOG_TITLE,
  LEAVE_NOW_HINT,
  LEAVING,
} from "./breaks-dialog-words.js";
import { FileBreaks, type OpenFile } from "./file-breaks.js";
import { useFocusKept } from "./use-focus-kept.js";

/**
 * Shows where a file's breaks are and lets the owner correct them, whether or
 * not the file was checked. Opened from a list, it steps through that list, so
 * a season is reviewed without coming back for each episode. A file is left once
 * what the owner asked for is stored: one whose change could not be stays open and
 * says so, and one opened again shows no break still on its way elsewhere. The
 * server may take long, so a second press leaves at once, having been told what
 * that risks.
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
  /** What the last press waits for; another press takes its place. */
  const waiting = useRef<Promise<boolean>>(undefined);
  const [leaving, setLeaving] = useState<keyof typeof LEAVING>();
  /** Holds the dialog open for this, or for nothing any more. */
  function waitFor(stored: Promise<boolean> | undefined, how: typeof leaving) {
    waiting.current = stored;
    setLeaving(stored && how);
  }
  /**
   * Goes on to `next` once what was asked of the open file is stored, and stays
   * when some of it could not be. Pressed while waiting, it goes on at once.
   */
  function leave(how: keyof typeof LEAVING, next: () => void) {
    const stored = waiting.current ? undefined : file.current?.finish();
    waitFor(stored, how);
    if (!stored) return next();
    void stored.then((isAllStored) => {
      if (waiting.current !== stored) return;
      waitFor(undefined, undefined);
      if (isAllStored) next();
    });
  }
  const close = () => leave("close", onClose);
  return (
    <WindowDialog title={DIALOG_TITLE} onClose={close}>
      <FileBreaks
        key={item.id}
        ref={file}
        item={item}
        visible={visible}
        isLeaving={leaving !== undefined}
      />
      {steps?.error && <RequestFeedback error={steps.error} />}
      <div className="dialog-actions">
        {leaving && (
          <p role="status" className="leaving-note">
            {LEAVING[leaving]} {LEAVE_NOW_HINT}
          </p>
        )}
        {steps && (
          <>
            <button
              disabled={!steps.hasPrevious}
              onClick={() => leave("step", () => steps.step(-1))}
            >
              Previous file
            </button>
            <button
              disabled={!steps.hasNext}
              onClick={() => leave("step", () => steps.step(1))}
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
