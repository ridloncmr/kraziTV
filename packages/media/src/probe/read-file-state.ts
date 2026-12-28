import type { Stats } from "node:fs";
import { stat as nodeStat } from "node:fs/promises";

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
}

interface ReadFileStateOptions {
  signal: AbortSignal;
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
 * afterwards, so one signal can serve a whole library.
 */
export async function readFileState(
  path: string,
  { signal, stat = nodeStat }: ReadFileStateOptions,
): Promise<FileState> {
  let onAbort = (): void => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error("The read was stopped"));
  });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    signal.throwIfAborted();
    const { size, mtimeMs, ctimeMs } = await Promise.race([
      stat(path),
      aborted,
    ]);
    return {
      stamp: { fileSize: size, fileModifiedAt: Math.trunc(mtimeMs) },
      changedAt: ctimeMs === undefined ? null : Math.trunc(ctimeMs),
    };
  } catch {
    return { stamp: { fileSize: null, fileModifiedAt: null }, changedAt: null };
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
