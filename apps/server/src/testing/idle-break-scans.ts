// A break scan service with nothing to look for, for tests only; production
// code must never import this module.
import type { BreakScanService } from "../break-scan/break-scan-service.js";

/** What a catalog scanner tells and asks the checks for breaks, doing nothing. */
export const idleBreakScans: Pick<
  BreakScanService,
  "lookAgain" | "countScanned"
> = {
  lookAgain: () => {},
  countScanned: async () => 0,
};
