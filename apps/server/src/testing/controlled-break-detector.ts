// Test-only break detector whose checks settle when the test says so.
import type { BreakDetection, BreakDetectionFacts } from "@krazitv/media";

interface PendingBreakCheck {
  path: string;
  facts: BreakDetectionFacts;
  stop: AbortController;
  resolve(found: BreakDetection | undefined): void;
  reject(error: unknown): void;
}

/**
 * Records every check and leaves it pending until the test settles it. Like
 * `detectBreaks`, a check whose `stop` aborts resolves with undefined.
 */
export class ControlledBreakDetector {
  readonly started: PendingBreakCheck[] = [];

  /** Starts a pending check; an arrow so it can be passed as a function. */
  readonly detect = (
    path: string,
    facts: BreakDetectionFacts,
    stop: AbortController,
  ): Promise<BreakDetection | undefined> =>
    new Promise((resolve, reject) => {
      this.started.push({ path, facts, stop, resolve, reject });
      stop.signal.addEventListener("abort", () => resolve(undefined), {
        once: true,
      });
    });
}
