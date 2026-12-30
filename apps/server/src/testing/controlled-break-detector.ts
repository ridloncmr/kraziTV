// Test-only break detector whose checks settle when the test says so.
import type {
  BreakDetection,
  BreakDetectionFacts,
  ChapterMark,
  FileState,
} from "@krazitv/media";

interface PendingDecode<Found> {
  path: string;
  facts: BreakDetectionFacts;
  stop: AbortController;
  /** Ends FFmpeg's run in a failure, before it is known whose fault that was. */
  failRun(): void;
  resolve(found: Found | undefined): void;
  reject(error: unknown): void;
}

/**
 * Records every check and leaves it pending until the test settles it. Like
 * `detectBreaks`, a check whose `stop` aborts resolves with undefined.
 */
export class ControlledBreakDetector {
  readonly started: PendingDecode<BreakDetection>[] = [];
  /** Every measuring of a file's loudness, which takes a check's place too. */
  readonly measured: PendingDecode<{ loudnessLufs: number | null }>[] = [];
  /** What the disk says of every file but those below; a test changes it to replace or delete them. */
  stamp: FileState["stamp"] = { fileSize: 700, fileModifiedAt: 1_600 };
  /** What the disk says of single files, by path. */
  readonly stamps = new Map<string, FileState["stamp"]>();
  /** Why a stamp of nulls could not be read: the file is gone, unless a test says otherwise. */
  readError: Error = Object.assign(new Error("Not there"), { code: "ENOENT" });

  /** What each file's own chapter marks are, by path; one left out has none. */
  readonly chapters = new Map<string, ChapterMark[]>();
  /** The paths whose chapters were read, in order. */
  readonly chapterReads: string[] = [];

  /** Reads the marks above; an arrow so it can be passed as a function. */
  readonly readChapters = async (path: string): Promise<ChapterMark[]> => {
    this.chapterReads.push(path);
    return this.chapters.get(path) ?? [];
  };

  /** Reads the state above; an arrow so it can be passed as a function. */
  readonly readState = async (path: string): Promise<FileState> => {
    const stamp = this.stamps.get(path) ?? this.stamp;
    const isUnread = stamp.fileSize === null;
    return {
      stamp,
      changedAt: null,
      ...(isUnread && { readError: this.readError }),
    };
  };

  /** Whether every media root can be read; a test clears it to unmount the drive. */
  isRootListed = true;

  /** Rejects as `assertStillListed` does; an arrow so it can be passed as a function. */
  readonly assertListed = async (): Promise<void> => {
    if (!this.isRootListed) throw new Error("Its entries are gone");
  };

  /** Starts a pending check; an arrow so it can be passed as a function. */
  readonly detect = pendingDecodes(this.started);

  /**
   * What every file measures at once. Unset, a test settles each measuring; one
   * that is about something else sets it, so that a clip never holds a place.
   */
  loudnessLufs: number | undefined;

  /** Starts a measuring, pending unless its answer is set above. */
  readonly measureLoudness = pendingDecodes(this.measured, () =>
    this.loudnessLufs === undefined
      ? undefined
      : { loudnessLufs: this.loudnessLufs },
  );
}

/**
 * Makes a decoder that adds each of its runs to `runs` and leaves it pending,
 * unless `answerNow` has an answer.
 */
function pendingDecodes<Found>(
  runs: PendingDecode<Found>[],
  answerNow: () => Found | undefined = () => undefined,
) {
  return (
    path: string,
    facts: BreakDetectionFacts,
    stop: AbortController,
    failRun: () => void,
  ): Promise<Found | undefined> =>
    new Promise((resolve, reject) => {
      runs.push({ path, facts, stop, failRun, resolve, reject });
      const answer = answerNow();
      if (answer !== undefined || stop.signal.aborted) resolve(answer);
      stop.signal.addEventListener("abort", () => resolve(undefined), {
        once: true,
      });
    });
}
