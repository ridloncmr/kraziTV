import {
  discoverMediaFiles,
  MediaDiscoveryError,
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

// Node runs file system calls on four threads by default. Staying below that
// leaves one free when a dead network drive holds every read here.
const CONCURRENT_READS = 3;

export interface FindNewFilesOptions {
  db: Kysely<DatabaseSchema>;
  signal: AbortSignal;
  now: () => number;
  /**
   * Holds one file thread at most, while listing and while reading states, and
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
    options: { signal: AbortSignal },
  ) => Promise<FileState>;
}

/** A root's sorted listing, or why the root says nothing reliable now. */
export type NewFilesResult =
  ({ kind: "found" } & SortedFiles) | { kind: "unavailable"; message: string };

/**
 * Finds one root's new and changed files without opening a media file or
 * writing anything. A root that cannot be listed, or that lists nothing while
 * the catalog has files, is unavailable, since an unmounted drive often looks
 * empty. Rejects if the signal aborts, so a partial read is never a result.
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
  let files: DiscoveredMediaFile[];
  try {
    files = await discover(root.path, { signal, oneCallAtATime });
  } catch (error) {
    if (signal.aborted || !(error instanceof MediaDiscoveryError)) throw error;
    return { kind: "unavailable", message: error.message };
  }
  // Timed on both sides, since a slow drive can take longer than a copy is
  // given to finish. The catalog is read last, so whatever the owner deleted
  // meanwhile counts.
  const startedAt = now();
  const listed = await readStates(files, { signal, oneCallAtATime, readState });
  const reads = { startedAt, endedAt: now() };
  const catalog = await readCatalogedFiles(db, root.id);
  signal.throwIfAborted();
  if (files.length === 0 && catalog.cataloged.size > 0) {
    return {
      kind: "unavailable",
      message: `Media root lists no files but the catalog has some: ${root.path}`,
    };
  }
  return { kind: "found", ...sortListedFiles(listed, catalog, reads) };
}

/** Reads every file's state, a few at a time or singly, keeping the listing's order. */
async function readStates(
  files: readonly DiscoveredMediaFile[],
  {
    signal,
    oneCallAtATime,
    readState,
  }: Required<
    Pick<FindNewFilesOptions, "signal" | "oneCallAtATime" | "readState">
  >,
): Promise<ListedFile[]> {
  const listed: ListedFile[] = [];
  // Given the real signal, a read stops waiting while its thread is still held.
  const readSignal = oneCallAtATime ? new AbortController().signal : signal;
  // One iterator shared by every reader hands each file out once.
  const queue = files.entries();
  const readNext = async (): Promise<void> => {
    for (const [index, file] of queue) {
      signal.throwIfAborted();
      const state = await readState(file.path, { signal: readSignal });
      listed[index] = { file, state };
    }
  };
  const readers = oneCallAtATime ? 1 : CONCURRENT_READS;
  await Promise.all(Array.from({ length: readers }, readNext));
  return listed;
}
