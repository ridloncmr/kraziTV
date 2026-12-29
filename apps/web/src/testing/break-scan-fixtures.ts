import type { BreakScanStatus } from "../http/contracts/break-scan.js";

/** A large library partway through being checked for breaks, with what a test changes. */
export function breakScanStatus(
  overrides: Partial<BreakScanStatus> = {},
): BreakScanStatus {
  return {
    state: "running",
    counts: { checking: 6, upNext: 11_245, checked: 1_204, failed: 3 },
    waiting: { forRetry: 0, forFile: 0 },
    totalCount: 12_455,
    lastFinishedAt: "2026-12-29T15:12:00.000Z",
    nextDayMsLeft: 50 * 60_000,
    allMsLeft: 26 * 60 * 60_000,
    ...overrides,
  };
}
