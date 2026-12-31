import { SignalError } from "../../../errors.js";
import type { ItemFailureReason } from "../../../signal-packager/contracts.js";

/**
 * Reports an FFmpeg process that closed before its output ever became usable,
 * which ends the session because the item it served never aired.
 */
export function prematureExit(): SignalError {
  return itemFailed(
    "FFmpeg exited before producing usable output",
    "premature_exit",
  );
}

/**
 * Reports a prepared item, a stand-in, or a session's first hardware process
 * that stayed silent past its readiness timeout, so a stalled startup fails
 * instead of leaving the channel quiet (ADR 0016, ADR 0020, ADR 0023).
 */
export function itemReadinessTimeout(): SignalError {
  return itemFailed(
    "FFmpeg item produced no usable output in time",
    "item_readiness_timeout",
  );
}

/**
 * Reports a prepared item whose held output passed its limit before its
 * commit, which ends the session because what it held is gone (ADR 0016).
 */
export function preparedOutputOverflow(): SignalError {
  return new SignalError(
    "packaging_failed",
    "Prepared FFmpeg item held more output than its limit before commit",
    { reason: "prepared_output_limit" },
  );
}

/**
 * Reports an airing item whose FFmpeg process went silent, whether hung or
 * finished early because its media was shorter than probed, so a stand-in
 * fills the rest of its airtime instead of dead air (ADR 0020).
 */
export function outputStalled(): SignalError {
  return itemFailed(
    "Airing FFmpeg item stopped producing output",
    "output_stalled",
  );
}

/** What the system ends a process with when its own code went wrong. */
const CRASH_SIGNALS: readonly unknown[] = ["SIGSEGV", "SIGILL", "SIGBUS"];

/**
 * Tells an FFmpeg that crashed, which may well work if it is run again, from one
 * that gave up on its media, and from one another program killed. SIGABRT is
 * left out: FFmpeg ends itself that way on media it cannot handle.
 */
export function isCrash(error: unknown): boolean {
  return (
    error instanceof SignalError && CRASH_SIGNALS.includes(error.details.signal)
  );
}

/** Limits a failure a stand-in can cover to the reasons a screen has words for. */
function itemFailed(message: string, reason: ItemFailureReason): SignalError {
  return new SignalError("packaging_failed", message, { reason });
}
