import type { Stats } from "node:fs";
import { stat as nodeStat } from "node:fs/promises";

import { mediaDriveCalls } from "../drive-calls/drive-call-limit.js";
import type { FileStamp } from "./contracts.js";

/** What the file system says about one file without opening it. */
export interface FileState {
  /** What a probe stores, so a later read can tell whether the file changed. */
  stamp: FileStamp;
  /**
   * Epoch milliseconds of the last change to the file or its details, which
   * copying cannot backdate as it can a modified time. Never stored. Null when
   * the state could not be read.
   */
  changedAt: number | null;
  /**
   * Why the state could not be read, as `stat` or a stop said it; only its
   * code tells a file that is not there from one that cannot be read.
   */
  readError?: unknown;
}

interface ReadFileStateOptions {
  signal: AbortSignal;
  /**
   * Leaves the state unknown rather than wait longer than this while dead
   * drives hold every place for a file call. Without it only a stop does.
   */
  maxWaitMs?: number;
  /**
   * After a stop, settles only once a read under way has, so the caller still
   * knows what a dead drive holds.
   */
  waitOutRead?: boolean;
  /** Node's `stat` unless a test replaces it. */
  stat?: (
    path: string,
  ) => Promise<
    Pick<Stats, "size" | "mtimeMs"> & Partial<Pick<Stats, "ctimeMs">>
  >;
}

/**
 * Reads one file's size and times, truncated to what the catalog stores. A
 * failure leaves them all unknown instead of rejecting, since each caller has
 * a better answer to an unreadable file. A stop ends the wait too, because a
 * dead network share can hold `stat` forever; it lets go of the signal
 * afterwards, so one signal can serve a whole library. A read left behind
 * keeps its place in the shared limit until its drive answers.
 */
export async function readFileState(
  path: string,
  {
    signal,
    maxWaitMs,
    waitOutRead = false,
    stat = nodeStat,
  }: ReadFileStateOptions,
): Promise<FileState> {
  let onAbort = (): void => {};
  try {
    signal.throwIfAborted();
    const read = mediaDriveCalls.run(() => stat(path), { signal, maxWaitMs });
    const stopped = new Promise<never>((_, reject) => {
      if (waitOutRead) return;
      onAbort = () => reject(new Error("The read was stopped"));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const { size, mtimeMs, ctimeMs } = await Promise.race([read, stopped]);
    return {
      stamp: { fileSize: size, fileModifiedAt: Math.trunc(mtimeMs) },
      changedAt: ctimeMs === undefined ? null : Math.trunc(ctimeMs),
    };
  } catch (readError) {
    return {
      stamp: { fileSize: null, fileModifiedAt: null },
      changedAt: null,
      readError,
    };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
