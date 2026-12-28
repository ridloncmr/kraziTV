// Test-only break detector whose checks settle when the test says so.
import type {
  BreakDetection,
  BreakDetectionFacts,
  FileState,
} from "@krazitv/media";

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
  /** What the disk says of every file; a test changes it to replace or delete one. */
  stamp: FileState["stamp"] = { fileSize: 700, fileModifiedAt: 1_600 };

  /** Reads the state above; an arrow so it can be passed as a function. */
  readonly readState = async (): Promise<FileState> => ({
    stamp: this.stamp,
    changedAt: null,
  });

  /** Starts a pending check; an arrow so it can be passed as a function. */
  readonly detect = (
    path: string,
    facts: BreakDetectionFacts,
    stop: AbortController,
  ): Promise<BreakDetection | undefined> =>
    new Promise((resolve, reject) => {
      this.started.push({ path, facts, stop, resolve, reject });
      if (stop.signal.aborted) resolve(undefined);
      stop.signal.addEventListener("abort", () => resolve(undefined), {
        once: true,
      });
    });
}
