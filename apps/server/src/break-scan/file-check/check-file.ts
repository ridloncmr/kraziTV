import {
  BreakDetectionError,
  MediaProbeError,
  hasChanged,
  isUnchanged,
  type BreakDetection,
  type BreakDetectionFacts,
  type ChapterMark,
  type FileState,
} from "@krazitv/media";
import type { TimerScheduler } from "@krazitv/signal";

import type { BreakCheckOutcome, BreakCheckTarget } from "../contracts.js";
import { startCheckTimeLimit } from "./check-time-limit.js";
import { UNREADABLE_REASON } from "./failure-reasons.js";
import type { MediaRootReads } from "./media-root-reads.js";

/** What runs FFmpeg and ffprobe for a check; tests replace both. */
export interface FileDecoders {
  /**
   * Looks through one file at low priority, as `detectBreaks` does: undefined
   * means `stop` was aborted, by the caller or by the decode itself. It calls
   * `onRunFailed` as FFmpeg has failed, which may be a while before it rejects.
   */
  detect: (
    path: string,
    facts: BreakDetectionFacts,
    stop: AbortController,
    onRunFailed: () => void,
  ) => Promise<BreakDetection | undefined>;
  /**
   * Measures how loud one file is, as `detectSilences` does, at low priority
   * and with the same meaning of undefined. Null is a file with no one loudness.
   */
  measureLoudness: (
    path: string,
    facts: BreakDetectionFacts,
    stop: AbortController,
    onRunFailed: () => void,
  ) => Promise<{ loudnessLufs: number | null } | undefined>;
  /** Reads one file's chapter marks without decoding; rejects when it cannot. */
  readChapters: (path: string, signal: AbortSignal) => Promise<ChapterMark[]>;
}

/** What checking one file needs from outside. */
interface FileCheckTools<Found> extends Pick<FileDecoders, "readChapters"> {
  /** Decodes the file for what the check is after, as `FileDecoders` say. */
  decode: (
    path: string,
    facts: BreakDetectionFacts,
    stop: AbortController,
  ) => Promise<Found | undefined>;
  roots: Pick<MediaRootReads, "readState" | "isReadable">;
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
 * `not_needed` is one whose own marks are breaks enough, unless it was asked
 * for all the same,
 * `root_unreadable` one whose media root cannot be read, and `file_missing` one
 * that is not on the disk while its root can be read.
 */
type FileCheckEnd<Found> =
  | BreakCheckOutcome<Found>
  | { kind: "not_needed" }
  | { kind: "root_unreadable" }
  | { kind: "file_missing" };

/**
 * Looks through one file and says how that went; rejects only when its chapters
 * cannot be stored. The file is opened more than once, so what was found counts
 * only if the file the catalog describes was there at both ends. The drive is
 * asked before FFmpeg or ffprobe opens anything, since neither can be stopped
 * on a dead one. Once `calledOff` aborts, the answer means nothing.
 */
export async function checkFile<Found>(
  target: BreakCheckTarget,
  calledOff: AbortSignal,
  tools: FileCheckTools<Found>,
): Promise<FileCheckEnd<Found>> {
  const { roots } = tools;
  const state = await roots.readState(target, calledOff);
  if (state === undefined) return { kind: "root_unreadable" };

  const end =
    withoutState(state, state.stamp) ??
    // Nothing found in another file would count, so it is not opened.
    (hasChanged(target, state.stamp)
      ? { kind: "file_changed", stamp: state.stamp }
      : await lookThrough(target, state.stamp, calledOff, tools));
  if (end.kind === "found" || end.kind === "not_needed") return end;
  return (await roots.isReadable(target, calledOff))
    ? end
    : { kind: "root_unreadable" };
}

/** Runs all that opens the file, then checks that it is still the same one. */
async function lookThrough<Found>(
  target: BreakCheckTarget,
  before: FileState["stamp"],
  calledOff: AbortSignal,
  tools: FileCheckTools<Found>,
): Promise<FileCheckEnd<Found>> {
  const end = await openFile(target, before, calledOff, tools);
  if (end.kind === "not_needed") return end;
  const after = await tools.roots.readState(target, calledOff);
  if (after === undefined) return { kind: "root_unreadable" };
  return (
    withoutState(after, before) ??
    (isUnchanged(before, after.stamp)
      ? end
      : { kind: "file_changed", stamp: before })
  );
}

/**
 * How a check ends when the file's own state could not be read, or undefined
 * when it was. Only a file that is not there can be waited for: a scan marks it
 * missing. Nothing else would ever tell the owner about one that cannot be read.
 */
function withoutState(
  { stamp, readError }: FileState,
  checked: FileState["stamp"],
):
  | Extract<FileCheckEnd<never>, { kind: "file_missing" | "failed" }>
  | undefined {
  if (stamp.fileSize !== null) return undefined;
  const { code } = (readError ?? {}) as NodeJS.ErrnoException;
  if (code === "ENOENT" || code === "ENOTDIR") return { kind: "file_missing" };
  return failed(
    new BreakDetectionError(UNREADABLE_REASON, { cause: readError }),
    checked,
  );
}

/** Runs ffprobe when the chapters are unread, then FFmpeg, under one time limit. */
async function openFile<Found>(
  target: BreakCheckTarget,
  stamp: FileState["stamp"],
  calledOff: AbortSignal,
  tools: FileCheckTools<Found>,
): Promise<BreakCheckOutcome<Found> | { kind: "not_needed" }> {
  const { path, facts } = target;
  const limit = startCheckTimeLimit(facts.durationMs, calledOff, tools.timers);
  try {
    if (target.hasUnreadChapters) {
      const read = await limit.run((stop) =>
        tools.readChapters(path, stop.signal),
      );
      // Without them kraziTV cannot tell whether to decode the file.
      if ("error" in read) return failed(read.error, stamp);
      const usesChapterMarks = await tools.saveChapters(
        target.mediaItemId,
        read.value,
      );
      if (usesChapterMarks && !target.includesChapterMarks) {
        return { kind: "not_needed" };
      }
      // Asked after the wait, or a check called off would open the file.
      if (calledOff.aborted) return { kind: "not_needed" };
    }
    const run = await limit.run((stop) => tools.decode(path, facts, stop));
    return "error" in run
      ? failed(run.error, stamp)
      : { kind: "found", found: run.value, stamp };
  } finally {
    limit.cancel();
  }
}

/** Words a failure for the owner: only the media package's own errors are meant for them. */
function failed(
  error: unknown,
  stamp: FileState["stamp"],
): Extract<BreakCheckOutcome<never>, { kind: "failed" }> {
  const isWorded =
    error instanceof BreakDetectionError || error instanceof MediaProbeError;
  const reason = isWorded
    ? error.message
    : "The check failed unexpectedly; see the server log";
  return { kind: "failed", reason, error, stamp };
}
