import type { SignalPlayoutItem } from "../signal-packager/contracts.js";

/**
 * Names a packaged item for sequence assertions: a program by its schedule
 * entry, off-air time by its message and airtime, so tests read as what aired.
 */
export function signalItemLabel(item: SignalPlayoutItem): string {
  return item.kind === "program"
    ? item.scheduleEntryId
    : `off_air(${item.message}, ${item.airtimeMs}ms)`;
}
