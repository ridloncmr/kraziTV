import { Fragment, useEffect, useRef, useState } from "react";
import { displayCount } from "../../controls/formatting/display-count.js";
import { fileName } from "../../controls/formatting/file-name.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { SegmentedProgressBar } from "../../controls/segmented-progress-bar/segmented-progress-bar.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import { apiRequest } from "../../http/api-client.js";
import { ApiError } from "../../http/api-error.js";
import type { TmdbKeyStatus } from "../../http/contracts/metadata.js";
import type { ScanStatus } from "../../http/contracts/scan.js";
import { toError } from "../../http/to-error.js";
import { useResource } from "../../http/resources/use-resource.js";
import { AVAILABILITY_LABELS } from "../../media-availability/availability-label.js";
import {
  LOOKUP_FAILED_LABEL,
  MATCH_STATE_LABELS,
} from "../content-metadata/match-state-label.js";
import { ScanAnimation } from "./scan-animation.js";
import { scanPath } from "../../scan-jobs/root-scan.js";
import { isScanRunning } from "../../scan-jobs/scan-running.js";
import type { FollowedScan } from "./use-scan-job.js";

/**
 * What each kind of job is called. A lookup retry also looks up files never
 * looked up, so its words never say "retry".
 */
const DIALOG_TITLES: Record<ScanStatus["kind"], string> = {
  scan: "Scanning media root",
  new_files: "Scanning new files",
  retry: "Looking up files on TMDB",
};

/** The codes a poll answers with once the server no longer holds the job. */
const LOST_CODES = new Set(["scan_not_found", "media_root_not_found"]);

/**
 * Follows one scan job, the `id` it first saw, until the user acknowledges its
 * outcome. Render it keyed by that `id`, so a later job of the same root can
 * never inherit this one's polled status. While the job runs it is busy, so
 * neither the title bar nor Escape closes it; closing the window does not
 * cancel the scan.
 */
export function ScanProgressDialog({
  job,
  visible,
  onAcknowledge,
  onReview,
}: {
  job: FollowedScan;
  /** False while the window is minimized or the page hidden, which pauses polling. */
  visible: boolean;
  /** OK, or closing a finished dialog: the page closes it and refreshes. */
  onAcknowledge: () => void;
  /** Acknowledges a scan that left items needing a choice and opens Review matches. */
  onReview: () => void;
}) {
  const path = scanPath(job.status.rootId);
  // "sending" until the DELETE answers, then the status it answered with.
  const [cancelReply, setCancelReply] = useState<ScanStatus | "sending">();
  const ok = useRef<HTMLButtonElement>(null);
  const [cancelError, setCancelError] = useState<Error>();
  // Closing the dialog aborts a pending cancel, so its late answer, a 401
  // after the session ended included, never speaks for a later session.
  const cancelOwner = useRef<AbortController>(null);
  useEffect(() => () => cancelOwner.current?.abort(), []);
  // Set once the job can no longer change, so polling stops for good.
  const [ended, setEnded] = useState(false);
  const poll = useResource<ScanStatus>(path, visible && !ended, 1_000);
  const polled = poll.data ?? job.status;
  const ending =
    polled.id !== job.status.id
      ? "superseded"
      : poll.error instanceof ApiError && LOST_CODES.has(poll.error.code)
        ? "lost"
        : null;
  const running = ending === null && isScanRunning(polled);
  if (!running && !ended) setEnded(true);
  const completed = ending === null && polled.phase === "completed";
  // Items this scan left needing the owner's choice, which offer Review
  // matches; only a completed scan reports them.
  const needChoice = completed ? (polled.summary?.ambiguousCount ?? 0) : 0;
  const newFilesNote =
    completed && polled.kind === "new_files" && polled.summary
      ? newFilesLine(polled.summary)
      : null;
  // Read once the scan completes, so its summary can say why titles come
  // from file names; a failed read says nothing rather than guess.
  const tmdbKey = useResource<TmdbKeyStatus>(
    completed ? "/metadata/tmdb-key" : null,
  );

  // An ending replaces Cancel with OK; it takes focus unless the user has
  // moved on to another window meanwhile.
  useEffect(() => {
    const active = document.activeElement;
    const panel = ok.current?.closest(".window-dialog");
    if (!running && (active === document.body || panel?.contains(active)))
      ok.current?.focus();
  }, [running]);

  /**
   * Asks the server to cancel. Only the server's answer says whether it took
   * the request, since a job that has started committing ignores it.
   */
  async function cancel(button: HTMLButtonElement): Promise<void> {
    // Disabling the focused button would drop focus to the page, so the
    // dialog panel keeps it.
    button.closest<HTMLElement>(".window-dialog")?.focus();
    setCancelReply("sending");
    setCancelError(undefined);
    const controller = new AbortController();
    cancelOwner.current = controller;
    try {
      const reply = await apiRequest<ScanStatus>(path, {
        method: "DELETE",
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setCancelReply(reply.id === job.status.id ? reply : undefined);
    } catch (failure) {
      if (controller.signal.aborted) return;
      setCancelReply(undefined);
      setCancelError(toError(failure));
    }
  }

  const reply = cancelReply === "sending" ? undefined : cancelReply;
  const cancelling =
    cancelReply === "sending" ||
    reply?.cancelRequested === true ||
    polled.cancelRequested;
  const committing =
    polled.phase === "committing" || reply?.phase === "committing";
  return (
    <WindowDialog
      title={DIALOG_TITLES[job.status.kind]}
      busy={running}
      onClose={onAcknowledge}
    >
      <ScanAnimation
        animating={
          ending === null &&
          (polled.phase === "discovering" ||
            polled.phase === "probing" ||
            polled.phase === "enriching")
        }
      />
      {/* The outcome's sentences share the live region with the status
          line, so a screen reader hears them with it. */}
      <div role="status" aria-live="polite">
        <p>{statusLine(polled, job.rootPath, ending)}</p>
        {ending === null && polled.phase === "failed" && (
          <p>The catalog is unchanged.</p>
        )}
        {completed && tmdbKey.data?.configured === false && (
          <p>TMDB isn&apos;t set up, so titles come from file names.</p>
        )}
        {completed && polled.kind === "retry" && polled.lookupCount === 0 && (
          <p>Nothing here needed a lookup.</p>
        )}
        {completed &&
          polled.kind === "scan" &&
          polled.summary?.discoveredCount === 0 && (
            <p>{noFilesFoundLine(polled.summary.supportedExtensions)}</p>
          )}
        {newFilesNote && <p>{newFilesNote}</p>}
        {completed && polled.summary && polled.summary.breakCheckCount > 0 && (
          <p>{breaksNextLine(polled.summary)}</p>
        )}
      </div>
      {running && <ScanProgress status={polled} />}
      {completed && polled.summary && (
        <dl className="facts">
          {summaryFacts(polled, polled.summary).map(([label, count]) => (
            <Fragment key={label}>
              <dt>{label}</dt>
              <dd>{displayCount(count)}</dd>
            </Fragment>
          ))}
        </dl>
      )}
      <RequestFeedback error={cancelError} />
      <div className="dialog-actions">
        {running ? (
          <button
            disabled={cancelling || committing}
            onClick={(event) => void cancel(event.currentTarget)}
          >
            {cancelling ? "Cancelling…" : "Cancel"}
          </button>
        ) : (
          <>
            {needChoice > 0 && (
              <button onClick={onReview}>Review matches…</button>
            )}
            <button ref={ok} onClick={onAcknowledge}>
              OK
            </button>
          </>
        )}
      </div>
    </WindowDialog>
  );
}

/**
 * A completed job's summary as the owner reads it: what the scan found and
 * what the lookups decided, in the match review's own words so the counts
 * name the states the item rows and Filter show. A retry never discovers or
 * probes, so it lists lookups only; a scan that looked nothing up lists files
 * only. A new-files scan's found files are the new and changed ones. Probed
 * files are the found files that could be read, so they are not listed again.
 */
function summaryFacts(
  status: ScanStatus,
  summary: NonNullable<ScanStatus["summary"]>,
): [label: string, count: number][] {
  const files: [string, number][] =
    status.kind !== "retry"
      ? [
          ["Files found", summary.discoveredCount],
          [AVAILABILITY_LABELS.probe_failed, summary.probeFailedCount],
          [AVAILABILITY_LABELS.missing, summary.missingCount],
        ]
      : [];
  const lookups: [string, number][] =
    status.lookupCount > 0
      ? [
          [MATCH_STATE_LABELS.matched, summary.matchedCount],
          [MATCH_STATE_LABELS.ambiguous, summary.ambiguousCount],
          [MATCH_STATE_LABELS.unmatched, summary.unmatchedCount],
          [LOOKUP_FAILED_LABEL, summary.lookupErrorCount],
        ]
      : [];
  return [...files, ...lookups];
}

// Fixed locale, so the extension list reads like the rest of the dialog.
const EXTENSION_LIST = new Intl.ListFormat("en-US", { type: "conjunction" });

/**
 * What a scan that found no files tells an owner who may have pointed at the
 * wrong folder: the extensions the server's discovery accepts, never a copy
 * kept here.
 */
function noFilesFoundLine(extensions: readonly string[]): string {
  return `No video files found. kraziTV looks for ${EXTENSION_LIST.format(extensions)} in this folder and its subfolders.`;
}

/**
 * What a completed new-files scan says beyond its counts. Files it left
 * because they were just written come first, so an owner who added one a
 * minute ago never reads that nothing was found.
 */
function newFilesLine(
  summary: NonNullable<ScanStatus["summary"]>,
): string | null {
  const { recentCount, discoveredCount } = summary;
  if (recentCount > 0)
    return `${displayCount(recentCount)} ${recentCount === 1 ? "file was" : "files were"} added in the last 15 minutes and may still be copying. Try again in a few minutes.`;
  return discoveredCount === 0 ? "No new or changed files were found." : null;
}

/**
 * Says that kraziTV goes on to look for breaks by itself, so an owner who later
 * sees that work never thinks they have to scan again.
 */
function breaksNextLine({
  breakCheckCount,
  discoveredCount,
}: NonNullable<ScanStatus["summary"]>): string {
  const where =
    discoveredCount === 1
      ? "this file"
      : `${displayCount(breakCheckCount)} of these files`;
  return `Next, kraziTV will look for commercial breaks in ${where}. You don't need to do anything.`;
}

/**
 * The live region's first line. It depends on the phase and the job's fixed
 * facts only, so screen readers hear phase changes, never each count or file
 * name. A lookup's endings say lookup, as its title does.
 */
function statusLine(
  status: ScanStatus,
  rootPath: string,
  ending: "lost" | "superseded" | null,
): string {
  const lookup = status.kind === "retry";
  if (ending === "lost")
    return lookup
      ? "This lookup is no longer running on the server. The catalog may be unchanged; look up again."
      : "This scan is no longer running on the server. The catalog may be unchanged; scan again.";
  if (ending === "superseded")
    return "A newer scan of this media root replaced this one.";
  switch (status.phase) {
    case "discovering":
      return `Looking for media files in ${rootPath}…`;
    case "probing":
      return "Reading media files…";
    case "enriching":
      return "Looking up media on TMDB…";
    case "committing":
      return "Saving to the catalog…";
    case "completed":
      return lookup ? "TMDB lookup completed." : "Scan completed.";
    case "failed":
      return status.error?.message ?? "";
    case "cancelled":
      return lookup
        ? "TMDB lookup cancelled. The catalog is unchanged."
        : "Scan cancelled. The catalog is unchanged.";
  }
}

/**
 * Counts and the progress bar of a running job, outside the live region.
 * Only probing and enriching know their totals, so the bar is determinate
 * only then. The bar is named for the job, a scan or a lookup.
 */
function ScanProgress({ status }: { status: ScanStatus }) {
  const step = progressStep(status);
  // A new-files scan has no count until its listing ends, and "0 found" would
  // read as an answer.
  const uncounted =
    status.kind === "new_files" && status.phase === "discovering";
  return (
    <>
      {step?.last && <p className="path-cell">{step.last}</p>}
      <SegmentedProgressBar
        label={status.kind === "retry" ? "Lookup progress" : "Scan progress"}
        progress={step && { value: step.done, max: Math.max(step.total, 1) }}
      />
      {!uncounted && (
        <p>
          {step
            ? `${displayCount(step.done)} of ${displayCount(step.total)} ${step.unit}`
            : `${displayCount(status.discoveredCount)} found`}
        </p>
      )}
    </>
  );
}

/** The determinate step a running job is in, or undefined while its total is unknown. */
function progressStep(status: ScanStatus) {
  if (status.phase === "probing") {
    return {
      done: status.settledCount,
      total: status.discoveredCount,
      unit: "files",
      last: status.currentPath && `Last read: ${fileName(status.currentPath)}`,
    };
  }
  if (status.phase === "enriching") {
    return {
      done: status.lookedUpCount,
      total: status.lookupCount,
      unit: "looked up",
      last: status.currentTitle && `Last looked up: ${status.currentTitle}`,
    };
  }
  return undefined;
}
