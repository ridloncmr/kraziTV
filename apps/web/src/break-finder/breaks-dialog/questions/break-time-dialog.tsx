import { useState } from "react";
import { WindowDialog } from "../../../controls/dialogs/window-dialog.js";
import { breakTime, parseBreakTime } from "../break-time.js";
import { TIME_HINT, TIME_LABEL, timeProblem } from "../breaks-dialog-words.js";

/**
 * Asks for an exact time in a file, for a new break or one that moves. Until the
 * owner types, it shows where the break is, also when that changes meanwhile.
 */
export function BreakTimeDialog({
  title,
  initialMs,
  durationMs,
  onTime,
  onClose,
}: {
  title: string;
  initialMs: number;
  durationMs: number;
  /**
   * Takes the time, and whether the owner typed it. A typed one is meant even
   * when it is the one shown, since the break may be on its way elsewhere.
   */
  onTime: (ms: number, isTyped: boolean) => void;
  onClose: () => void;
}) {
  const initial = breakTime(initialMs);
  const [typed, setTyped] = useState<string>();
  const text = typed ?? initial;
  const [problem, setProblem] = useState<string>();
  /** Uses the time, or says what is wrong with it. */
  function submit() {
    // The shown time is rounded, so the same one still means the exact one.
    const ms = text.trim() === initial ? initialMs : parseBreakTime(text);
    const wrong = timeProblem(ms, durationMs);
    setProblem(wrong);
    if (wrong !== undefined || ms === undefined) return;
    onClose();
    onTime(ms, typed !== undefined);
  }
  return (
    <WindowDialog title={title} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label>
          {TIME_LABEL}
          <input
            value={text}
            autoComplete="off"
            onFocus={(event) => event.target.select()}
            onChange={(event) => setTyped(event.target.value)}
          />
        </label>
        <small className="secondary">{TIME_HINT}</small>
        {problem && (
          <p role="alert" className="error-message">
            {problem}
          </p>
        )}
        <div className="dialog-actions">
          <button type="submit">OK</button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </WindowDialog>
  );
}
