import {
  BreakDetectionError,
  MediaProbeError,
  isUnchanged,
  type BreakDetection,
  type BreakDetectionFacts,
  type ChapterMark,
  type FileState,
} from "@krazitv/media";

import type { BreakCheckOutcome, BreakCheckTarget } from "./contracts.js";

/** What checking one file needs from outside; tests replace all of it. */
export interface FileCheckTools {
  /**
   * Looks through one file at low priority, as `detectBreaks` does: undefined
   * means `stop` was aborted, by the caller or by the decode itself.
   */
  detect: (
    path: string,
    facts: BreakDetectionFacts,
    stop: AbortController,
  ) => Promise<BreakDetection | undefined>;
  /** Reads one file's chapter marks without decoding; rejects when it cannot. */
  readChapters: (path: string, signal: AbortSignal) => Promise<ChapterMark[]>;
  /** Reads one file's size and times as `readFileState` does; it never rejects. */
  readState: (
    path: string,
    options: { signal: AbortSignal },
  ) => Promise<FileState>;
}

/**
 * Looks through one file and says how that went; never rejects. The file is
 * opened more than once, so what was found counts only if the same file was
 * there at both ends. After the caller aborts `stop` the outcome means nothing.
 */
export async function checkFile(
  { path, facts }: Pick<BreakCheckTarget, "path" | "facts">,
  stop: AbortController,
  { detect, readState }: Pick<FileCheckTools, "detect" | "readState">,
): Promise<BreakCheckOutcome> {
  const { signal } = stop;
  const { stamp: before } = await readState(path, { signal });
  // Without a state to compare, no result could be kept.
  if (before.fileSize === null) return { kind: "file_changed", stamp: before };

  let outcome: BreakCheckOutcome;
  try {
    const found = await detect(path, facts, stop);
    // Stopped by the decode itself. A failure, since a request left waiting
    // would be repeated forever, and nothing can be read after a stop.
    if (found === undefined) {
      const reason = "The check was cut short";
      return {
        kind: "failed",
        reason,
        error: new Error(reason),
        stamp: before,
      };
    }
    outcome = { kind: "found", found, stamp: before };
  } catch (error) {
    outcome = {
      kind: "failed",
      reason: failureReason(error),
      error,
      stamp: before,
    };
  }
  const { stamp: after } = await readState(path, { signal });
  return isUnchanged(before, after)
    ? outcome
    : { kind: "file_changed", stamp: before };
}

/**
 * Reads the chapter marks of a file no scan read them from; never rejects. A
 * failure ends the check, since without them kraziTV cannot tell whether to
 * decode the file. After the caller aborts `signal` the answer means nothing.
 */
export async function readUnreadChapters(
  path: string,
  signal: AbortSignal,
  { readChapters }: Pick<FileCheckTools, "readChapters">,
): Promise<
  | { kind: "read"; chapters: ChapterMark[] }
  | Extract<BreakCheckOutcome, { kind: "failed" }>
> {
  try {
    return { kind: "read", chapters: await readChapters(path, signal) };
  } catch (error) {
    return {
      kind: "failed",
      reason: failureReason(error),
      error,
      stamp: { fileSize: null, fileModifiedAt: null },
    };
  }
}

/** The reason to store: only the media package's own errors are worded for it. */
function failureReason(error: unknown): string {
  return error instanceof BreakDetectionError ||
    error instanceof MediaProbeError
    ? error.message
    : "The check failed unexpectedly; see the server log";
}
