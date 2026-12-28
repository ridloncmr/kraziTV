import type { Stats } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { extname, join, parse } from "node:path";

import { mediaDriveCalls } from "../../drive-calls/drive-call-limit.js";
import {
  currentPathPlatform,
  normalizeMediaPath,
  type NormalizedMediaPath,
  type PathPlatform,
} from "../../paths/media-path.js";
import { compareOrdinal, isSkippedEntry } from "../directory-entries.js";
import { MediaDiscoveryError } from "../media-discovery-error.js";
import {
  TypedFolderReader,
  type EntryKind,
  type TypedEntry,
} from "./typed-folder-reader.js";

/**
 * The lowercase file extensions discovery accepts, in the order the owner
 * reads them. The one list: the server carries it to the web app so a scan
 * that finds nothing can say what kraziTV looks for.
 */
export const SUPPORTED_MEDIA_EXTENSIONS: readonly string[] = [
  ".mkv",
  ".mp4",
  ".m4v",
  ".avi",
  ".mov",
  ".ts",
  ".webm",
];

const SUPPORTED_EXTENSIONS = new Set(SUPPORTED_MEDIA_EXTENSIONS);

export interface DiscoveredMediaFile extends NormalizedMediaPath {
  /**
   * The filename without its final extension: the display title when path
   * hints cannot name the file better.
   */
  title: string;
}

export interface DiscoverMediaFilesOptions {
  signal?: AbortSignal;
  /** Called with the running count of supported files found so far, for progress only. */
  onDiscovered?: (count: number) => void;
  /**
   * Never has more than one file call under way, and settles only once it has
   * answered, so a dead drive holds one of Node's file threads at most. Costs
   * one more call for each entry, and leaves out an entry that alone cannot be
   * read. Without it a folder is listed with its entries' types.
   */
  oneCallAtATime?: boolean;
}

/** One name in a folder, with its kind unless that takes a call of its own. */
type FolderEntry = Pick<TypedEntry, "name"> & Partial<TypedEntry>;

/**
 * Failures that concern one entry, from a drive that did answer: it was deleted
 * meanwhile, or the system keeps it to itself.
 */
const ENTRY_ONLY_FAILURES = new Set(["ENOENT", "EACCES", "EPERM", "EBUSY"]);

/** What traversal has gathered so far, and what it lists folders with. */
interface Listing {
  /** Absent when each entry's type is asked for by itself. */
  typedFolders?: TypedFolderReader;
  files: DiscoveredMediaFile[];
  /** Whether an entry was left out because it alone seemed unreadable. */
  leftOutEntry: boolean;
}

/**
 * Lists every supported media file below an accessible root, ordered by identity
 * key. Hidden entries and directory links are skipped; any traversal error or
 * cancellation fails the whole call so callers never act on a partial listing.
 */
export async function discoverMediaFiles(
  rootPath: string,
  options: DiscoverMediaFilesOptions = {},
): Promise<DiscoveredMediaFile[]> {
  const platform = currentPathPlatform();
  const root = normalizeMediaPath(rootPath, platform);
  if (!root) {
    throw new MediaDiscoveryError(
      "invalid_root_path",
      `Media root is not an absolute path: ${rootPath}`,
      rootPath,
    );
  }

  await assertDirectory(root.path, options.signal);

  const typedFolders = options.oneCallAtATime
    ? undefined
    : new TypedFolderReader();
  const listing: Listing = { typedFolders, files: [], leftOutEntry: false };
  try {
    await collect(root, platform, listing, options);
  } finally {
    await typedFolders?.close();
  }
  if (listing.leftOutEntry) {
    await assertStillListed(root.path, options.signal);
  }
  // An abort during the last filesystem call must still reject.
  throwIfCancelled(options.signal, root.path);
  return listing.files.sort((a, b) => compareOrdinal(a.pathKey, b.pathKey));
}

// The root itself may be a link because it was configured explicitly.
async function assertDirectory(path: string, signal?: AbortSignal) {
  let isDirectory: boolean;
  try {
    isDirectory = (
      await callDrive(path, () => stat(path), signal)
    ).isDirectory();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new MediaDiscoveryError(
        "root_not_found",
        `Media root does not exist: ${path}`,
        path,
        { cause: error },
      );
    }
    throw traversalFailed(path, error);
  }

  if (!isDirectory) {
    throw new MediaDiscoveryError(
      "root_not_directory",
      `Media root is not a directory: ${path}`,
      path,
    );
  }
}

/**
 * Rejects unless the root still names something. When a file listed or named a
 * moment ago is gone, this tells one deleted file from an unmounted drive,
 * whose empty mount folder usually stays.
 */
export async function assertStillListed(
  rootPath: string,
  signal?: AbortSignal,
): Promise<void> {
  const entries = await readFolder(rootPath, undefined, signal);
  if (entries.every(({ name }) => isSkippedEntry(name))) {
    throw traversalFailed(rootPath, new Error("Its entries are gone"));
  }
}

// Depth-first and sequential: ordering comes from the final sort, not traversal.
async function collect(
  directory: NormalizedMediaPath,
  platform: PathPlatform,
  listing: Listing,
  options: DiscoverMediaFilesOptions,
) {
  const { signal } = options;
  for (const entry of await readFolder(
    directory.path,
    listing.typedFolders,
    signal,
  )) {
    if (isSkippedEntry(entry.name)) {
      continue;
    }

    // Names Windows would alias to another path cannot get a trustworthy key.
    const child = normalizeMediaPath(
      join(directory.path, entry.name),
      platform,
    );
    if (!child) {
      continue;
    }

    const kind = entry.kind ?? (await readEntryKind(child.path, signal));
    if (kind === undefined) {
      listing.leftOutEntry = true;
      continue;
    }

    if (kind === "folder") {
      await collect(child, platform, listing, options);
    } else if (
      SUPPORTED_EXTENSIONS.has(extname(entry.name).toLowerCase()) &&
      (kind === "file" ||
        (kind === "link" && (await isFileLink(child.path, signal))))
    ) {
      listing.files.push({ ...child, title: parse(entry.name).name });
      options.onDiscovered?.(listing.files.length);
    }
  }
}

// Names alone take one call, whatever the drive. Typed folders may take one
// more for every entry, but never two at once.
async function readFolder(
  path: string,
  typedFolders?: TypedFolderReader,
  signal?: AbortSignal,
): Promise<FolderEntry[]> {
  const list = async (): Promise<FolderEntry[]> =>
    typedFolders
      ? typedFolders.read(path)
      : (await readdir(path)).map((name) => ({ name }));
  try {
    return await callDrive(path, list, signal);
  } catch (error) {
    throw traversalFailed(path, error);
  }
}

// An entry that alone cannot be read is left out, because a listing that
// carries types never asks about it and so never fails on it. Traversal then
// checks that the root itself is still there.
async function readEntryKind(
  path: string,
  signal?: AbortSignal,
): Promise<EntryKind | undefined> {
  let type: Stats;
  try {
    type = await callDrive(path, () => lstat(path), signal);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined && ENTRY_ONLY_FAILURES.has(code)) {
      return undefined;
    }
    throw traversalFailed(path, error);
  }
  if (type.isDirectory()) return "folder";
  if (type.isFile()) return "file";
  return type.isSymbolicLink() ? "link" : "other";
}

// Only file links are followed; dangling links are skipped like absent files.
async function isFileLink(path: string, signal?: AbortSignal) {
  try {
    return (await callDrive(path, () => stat(path), signal)).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ELOOP") {
      return false;
    }
    throw traversalFailed(path, error);
  }
}

// Every file call goes through the process's shared limit. A stop while
// waiting for a place there is a cancellation like any other.
async function callDrive<T>(
  path: string,
  call: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  throwIfCancelled(signal, path);
  try {
    return await mediaDriveCalls.run(call, { signal });
  } catch (error) {
    throwIfCancelled(signal, path);
    throw error;
  }
}

// Cancellation is cooperative, checked before each filesystem operation.
function throwIfCancelled(signal: AbortSignal | undefined, path: string) {
  if (signal?.aborted) {
    throw new MediaDiscoveryError(
      "cancelled",
      "Media discovery was cancelled",
      path,
      { cause: signal.reason },
    );
  }
}

// Wraps OS errors so callers see one discovery failure type; a cancellation
// already is one.
function traversalFailed(path: string, cause: unknown) {
  if (cause instanceof MediaDiscoveryError) return cause;
  return new MediaDiscoveryError(
    "traversal_failed",
    `Could not read media path: ${path}`,
    path,
    { cause },
  );
}
