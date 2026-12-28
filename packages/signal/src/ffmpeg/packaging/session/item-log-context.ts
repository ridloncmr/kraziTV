import { SignalError } from "../../../errors.js";
import type { LogContext } from "../../../runtime/signal-logger.js";
import type {
  ItemFailure,
  ItemFailureReason,
  SignalPlayoutItem,
} from "../../../signal-packager/contracts.js";

/**
 * Builds safe item identity context without retaining or logging its media
 * path. The one place packaging names an item in logs and diagnostics, so the
 * path can never leak through one call site that spelled the fields out.
 */
export function itemContext(item: SignalPlayoutItem): LogContext {
  if (item.kind === "off_air") {
    return { channelId: item.channelId, item: "off_air" };
  }
  return {
    channelId: item.channelId,
    scheduleEntryId: item.scheduleEntryId,
    mediaItemId: item.mediaItemId,
  };
}

/**
 * Names why an item failed, for a log or a description of the broadcast,
 * without carrying its stderr or cause.
 */
export function failureSummary(error: unknown): ItemFailure {
  if (!(error instanceof SignalError)) return { code: "packaging_failed" };
  const code =
    error.code === "packaging_start_failed" ? error.code : "packaging_failed";
  const { reason } = error.details;
  return isItemFailureReason(reason) ? { code, reason } : { code };
}

// Keyed by reason, so one added to the type cannot be missing here.
const ITEM_FAILURE_REASONS: Record<ItemFailureReason, true> = {
  premature_exit: true,
  item_readiness_timeout: true,
  output_stalled: true,
};

/** Recognizes a session's own reason among an error's untyped details. */
function isItemFailureReason(reason: unknown): reason is ItemFailureReason {
  return (
    typeof reason === "string" && Object.hasOwn(ITEM_FAILURE_REASONS, reason)
  );
}
