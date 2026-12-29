import { useCallback, useRef } from "react";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { SegmentedProgressBar } from "../../controls/segmented-progress-bar/segmented-progress-bar.js";
import type { BreakScanStatus } from "../../http/contracts/break-scan.js";
import { useMutation } from "../../http/resources/use-resource.js";
import {
  estimateWords,
  PAUSE_LABEL,
  PROGRESS_LABEL,
  RESUME_LABEL,
  stateWords,
  waitingWords,
  WHAT_TO_EXPECT,
} from "../break-finder-words.js";
import { filesLeft } from "./files-left.js";

/** The top of Break Finder: what is happening, how long is left, and the pause. */
export function ProgressOverview({
  status,
  onChanged,
}: {
  status: BreakScanStatus;
  /** Reads the status again at once, after a pause or resume took effect. */
  onChanged: () => void;
}) {
  // The server's work goes on without this window, so closing it right after
  // a press must not take the press back.
  const change = useMutation({ outlivesClose: true });
  const summary = useRef<HTMLParagraphElement>(null);
  // The button goes when nothing is left to hold back, also right after a
  // press. React runs this before it removes the button, so the focus it still
  // has moves to what is happening instead of dropping to the page.
  const keepFocus = useCallback(
    (button: HTMLButtonElement) => () => {
      if (document.activeElement === button) summary.current?.focus();
    },
    [],
  );
  const left = filesLeft(status);
  const waiting = waitingWords(status);
  const isPaused = status.state === "paused";
  const { title, detail } = stateWords(status, new Date());
  return (
    <section className="break-overview">
      <div className="break-overview-heading">
        <p ref={summary} tabIndex={-1}>
          <strong role="status">{title}</strong>
          {detail && `: ${detail}`}
        </p>
        {/* Files that wait are checked once they can be, so a pause holds them too. */}
        {(isPaused || left > 0 || waiting.length > 0) && (
          // Never disabled while it is sent, which would drop keyboard focus;
          // a second press meanwhile sends nothing.
          <button
            ref={keepFocus}
            onClick={() =>
              void change.run(
                `/break-scan/${isPaused ? "resume" : "pause"}`,
                "POST",
                undefined,
                onChanged,
              )
            }
          >
            {isPaused ? RESUME_LABEL : PAUSE_LABEL}
          </button>
        )}
      </div>
      <RequestFeedback loading={change.pending} error={change.error} />
      {left > 0 && (
        <>
          <SegmentedProgressBar
            label={PROGRESS_LABEL}
            progress={{ value: status.counts.checked, max: status.totalCount }}
          />
          {estimateWords(status).map((line) => (
            <p key={line}>{line}</p>
          ))}
        </>
      )}
      {waiting.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <p className="secondary">{WHAT_TO_EXPECT}</p>
    </section>
  );
}
