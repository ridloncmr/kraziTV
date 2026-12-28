import {
  BreakDetectionError,
  MediaProbeError,
  isUnchanged,
  type BreakDetection,
  type BreakDetectionFacts,
  type ChapterMark,
  type FileState,
} from "@krazitv/media";
import type { TimerScheduler } from "@krazitv/signal";

import type { BreakCheckOutcome, BreakCheckTarget } from "../contracts.js";
import { startCheckTimeLimit } from "./check-time-limit.js";
import type { MediaRootReads } from "./media-root-reads.js";

/** What runs FFmpeg and ffprobe for a check; tests replace both. */
export interface FileDecoders {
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
}

/** What checking one file needs from outside. */
interface FileCheckTools extends FileDecoders {
  roots: Pick<MediaRootReads, "readStamp" | "isReadable">;
  timers: TimerScheduler;
  /**
   * Stores the chapters of a file no scan read them from, and answers whether
   * they are breaks enough to leave it unchecked.
   */
  saveChapters: (
    mediaItemId: string,
    chapters: readonly ChapterMark[],
  ) => Promise<boolean>;
}

/**
 * How checking a file ended. Only an outcome says something about the file:
 * `not_needed` is one kraziTV chose whose own marks are breaks enough, and
 * `root_unreadable` one whose media root cannot be read.
 */
type FileCheckEnd =
  BreakCheckOutcome | { kind: "not_needed" } | { kind: "root_unreadable" };

/**
 * Looks through one file and says how that went; rejects only when its chapters
 * cannot be stored. The file is opened more than once, so what was found counts
 * only if the same file was there at both ends. The drive is asked before
 * FFmpeg or ffprobe opens anything, since neither can be stopped on a dead one.
 * Once `calledOff` aborts, the answer means nothing.
 */
export async function checkFile(
  target: BreakCheckTarget,
  calledOff: AbortSignal,
  tools: FileCheckTools,
): Promise<FileCheckEnd> {
  const { roots } = tools;
  const stamp = await roots.readStamp(target, calledOff);
  if (stamp === undefined) return { kind: "root_unreadable" };

  const end =
    // Without a state to compare, no result could be kept.
    stamp.fileSize === null
      ? { kind: "file_changed" as const, stamp }
      : await lookThrough(target, stamp, calledOff, tools);
  if (end.kind !== "failed" && end.kind !== "file_changed") return end;
  return (await roots.isReadable(target, calledOff))
    ? end
    : { kind: "root_unreadable" };
}

/** Runs all that opens the file, then checks that it is still the same one. */
async function lookThrough(
  target: BreakCheckTarget,
  before: FileState["stamp"],
  calledOff: AbortSignal,
  tools: FileCheckTools,
): Promise<FileCheckEnd> {
  const { path, facts } = target;
  const limit = startCheckTimeLimit(facts.durationMs, calledOff, tools.timers);
  let outcome: BreakCheckOutcome;
  try {
    if (target.hasUnreadChapters) {
      const read = await limit.run((stop) =>
        tools.readChapters(path, stop.signal),
      );
      // Without them kraziTV cannot tell whether to decode the file.
      if ("error" in read) return failed(read.error, before);
      const usesChapterMarks = await tools.saveChapters(
        target.mediaItemId,
        read.value,
      );
      if (usesChapterMarks && !target.isRequested) {
        return { kind: "not_needed" };
      }
      // Asked after the wait, or a check called off would open the file.
      if (calledOff.aborted) return { kind: "not_needed" };
    }
    const run = await limit.run((stop) => tools.detect(path, facts, stop));
    outcome =
      "error" in run
        ? failed(run.error, before)
        : { kind: "found", found: run.value, stamp: before };
  } finally {
    limit.cancel();
  }
  const after = await tools.roots.readStamp(target, calledOff);
  if (after === undefined) return { kind: "root_unreadable" };
  return isUnchanged(before, after)
    ? outcome
    : { kind: "file_changed", stamp: before };
}

/** Words a failure for the owner: only the media package's own errors are meant for them. */
function failed(
  error: unknown,
  stamp: FileState["stamp"],
): Extract<BreakCheckOutcome, { kind: "failed" }> {
  const isWorded =
    error instanceof BreakDetectionError || error instanceof MediaProbeError;
  const reason = isWorded
    ? error.message
    : "The check failed unexpectedly; see the server log";
  return { kind: "failed", reason, error, stamp };
}
