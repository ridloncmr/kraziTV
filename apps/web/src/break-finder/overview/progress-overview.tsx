import { useCallback, useRef, useState } from "react";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { SegmentedProgressBar } from "../../controls/segmented-progress-bar/segmented-progress-bar.js";
import type { BreakScanStatus } from "../../http/contracts/break-scan.js";
import { useMutation } from "../../http/resources/use-resource.js";
import {
  CANNOT_USE_FFMPEG,
  estimateWords,
  HOW_CHECKING_STARTS,
  PAUSE_LABEL,
  PROGRESS_LABEL,
  RESUME_LABEL,
  stateWords,
  waitingWords,
  WHAT_TO_EXPECT,
} from "../break-finder-words.js";
import { FindBreaksDialog } from "../find-breaks/find-breaks-dialog.js";
import {
  askedFilesWords,
  CHECK_LIBRARY_LABEL,
} from "../find-breaks/find-breaks-words.js";
import { filesLeft } from "./files-left.js";

/**
 * The top of Break Finder: what is happening, how long is left, the pause, and
 * the way to have the whole library checked.
 */
export function ProgressOverview({
  status,
  onChanged,
}: {
  status: BreakScanStatus;
  /** Reads the status again at once, after a pause, a resume, or a request took effect. */
  onChanged: () => void;
}) {
  // The server's work goes on without this window, so closing it right after
  // a press must not take the press back.
  const change = useMutation({ outlivesClose: true });
  const [checkingLibrary, setCheckingLibrary] = useState(false);
  const [asked, setAsked] = useState("");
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
  // Clips to measure are work too, though they are not counted as left. Files
  // that wait are checked once they can be, so a pause holds them as well.
  const canPause =
    (status.state !== "caught_up" && status.state !== "nothing_to_check") ||
    waiting.length > 0;
  // Nothing tries FFmpeg during a media scan, so it may have been mended by then.
  const isFfmpegToBlame =
    status.cannotUseFfmpeg &&
    (status.state === "measuring_loudness" ||
      (left > 0 && status.state !== "waiting_for_media_scan"));
  const { title, detail } = stateWords(status, new Date());
  return (
    <section className="break-overview">
      <div className="break-overview-heading">
        <p ref={summary} tabIndex={-1}>
          <strong role="status">{title}</strong>
          {detail && `: ${detail}`}
        </p>
        <div className="row-actions">
          {canPause && (
            // Never disabled while it is sent, which would drop keyboard focus;
            // a second press meanwhile sends nothing.
            <button
              ref={keepFocus}
              onClick={() => {
                setAsked("");
                void change.run(
                  `/break-scan/${isPaused ? "resume" : "pause"}`,
                  "POST",
                  undefined,
                  onChanged,
                );
              }}
            >
              {isPaused ? RESUME_LABEL : PAUSE_LABEL}
            </button>
          )}
          <button
            onClick={() => {
              // An earlier pause that failed must not read as this one failing.
              change.clearError();
              setAsked("");
              setCheckingLibrary(true);
            }}
          >
            {CHECK_LIBRARY_LABEL}…
          </button>
        </div>
      </div>
      {status.state === "nothing_to_check" && <p>{HOW_CHECKING_STARTS}</p>}
      <RequestFeedback
        loading={change.pending}
        error={change.error}
        message={asked}
      />
      {left > 0 && (
        <SegmentedProgressBar
          label={PROGRESS_LABEL}
          progress={{ value: status.counts.checked, max: status.totalCount }}
        />
      )}
      {isFfmpegToBlame && <p>{CANNOT_USE_FFMPEG}</p>}
      {/* No time can be told while nothing gets done. */}
      {left > 0 &&
        !isFfmpegToBlame &&
        estimateWords(status).map((line) => <p key={line}>{line}</p>)}
      {waiting.map((line) => (
        <p key={line}>{line}</p>
      ))}
      <p className="secondary">{WHAT_TO_EXPECT}</p>
      {checkingLibrary && (
        <FindBreaksDialog
          files={{ kind: "library" }}
          onAsked={(fileCount) => {
            setCheckingLibrary(false);
            setAsked(askedFilesWords(fileCount));
            onChanged();
          }}
          onClose={() => setCheckingLibrary(false)}
        />
      )}
    </section>
  );
}
