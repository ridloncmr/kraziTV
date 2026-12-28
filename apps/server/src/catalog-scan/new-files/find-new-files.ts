import {
  assertStillListed,
  discoverMediaFiles,
  MediaDiscoveryError,
  readEach,
  readFileState,
  type DiscoveredMediaFile,
  type FileState,
} from "@krazitv/media";
import type { Kysely } from "kysely";

import type { DatabaseSchema } from "../../database/schema/database-schema.js";
import type { MediaRoot } from "../../media-roots/contracts.js";
import { readCatalogedFiles } from "./cataloged-files.js";
import {
  sortListedFiles,
  type ListedFile,
  type SortedFiles,
} from "./sort-listed-files.js";

export interface FindNewFilesOptions {
  db: Kysely<DatabaseSchema>;
  signal: AbortSignal;
  now: () => number;
  /**
   * Makes one file call at a time, while listing and while reading states, and
   * after an abort settles only once the last call has, so a caller that stops
   * waiting still knows what a dead drive holds. Without it an abort ends the
   * reads' wait at once.
   */
  oneCallAtATime?: boolean;
  /** Lists the root; tests replace it to control traversal. */
  discover?: (
    rootPath: string,
    options: { signal: AbortSignal; oneCallAtATime: boolean },
  ) => Promise<DiscoveredMediaFile[]>;
  /** Reads one file's size and times; tests replace it to control both. */
  readState?: (
    path: string,
    options: { signal: AbortSignal; waitOutRead: boolean },
  ) => Promise<FileState>;
}

/** A root's sorted listing, or why the root says nothing reliable now. */
export type NewFilesResult =
  ({ kind: "found" } & SortedFiles) | { kind: "unavailable"; message: string };

/**
 * Finds one root's new and changed files without opening a media file or
 * writing anything. A root that cannot be listed, or that lists nothing while
 * the catalog has files, is unavailable, since an unmounted drive often looks
 * empty. So is one unmounted while its files are read. Rejects if the signal
 * aborts, so a partial read is never a result.
 */
export async function findNewFiles(
  root: Pick<MediaRoot, "id" | "path">,
  {
    db,
    signal,
    now,
    oneCallAtATime = false,
    discover = discoverMediaFiles,
    readState = readFileState,
  }: FindNewFilesOptions,
): Promise<NewFilesResult> {
  let listed: ListedFile[];
  let reads: { startedAt: number; endedAt: number };
  try {
    const files = await discover(root.path, { signal, oneCallAtATime });
    // Timed on both sides, since a slow drive can take longer than a copy is
    // given to finish.
    const startedAt = now();
    listed = await readEach(
      files,
      async (file): Promise<ListedFile> => {
        signal.throwIfAborted();
        const waitOutRead = oneCallAtATime;
        const state = await readState(file.path, { signal, waitOutRead });
        return { file, state };
      },
      { oneCallAtATime },
    );
    reads = { startedAt, endedAt: now() };
    if (listed.some(({ state }) => state.stamp.fileSize === null)) {
      await assertStillListed(root.path, signal);
    }
  } catch (error) {
    if (signal.aborted || !(error instanceof MediaDiscoveryError)) throw error;
    return { kind: "unavailable", message: error.message };
  }
  // Read last, so whatever the owner deleted meanwhile counts.
  const catalog = await readCatalogedFiles(db, root.id);
  signal.throwIfAborted();
  if (listed.length === 0 && catalog.cataloged.size > 0) {
    return {
      kind: "unavailable",
      message: `Media root lists no files but the catalog has some: ${root.path}`,
    };
  }
  return { kind: "found", ...sortListedFiles(listed, catalog, reads) };
}
