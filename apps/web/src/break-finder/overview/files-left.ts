import type { BreakScanStatus } from "../../http/contracts/break-scan.js";

/**
 * How many files are being checked or in line for it. Those that wait for a
 * retry or their drive are not, so at zero there is no progress or time left
 * to show, however many wait.
 */
export function filesLeft({ counts }: BreakScanStatus): number {
  return counts.checking + counts.upNext;
}
