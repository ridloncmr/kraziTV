import type { Stats } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { extname, join, parse } from "node:path";

import { mediaDriveCalls } from "../../drive-calls/drive-call-limit.js";
import { readEach } from "../../drive-calls/read-each.js";
import {
  currentPathPlatform,
  normalizeMediaPath,
  type NormalizedMediaPath,
  type PathPlatform,
} from "../../paths/media-path.js";
import { compareOrdinal, isSkippedEntry } from "../directory-entries.js";
import { MediaDiscoveryError } from "../media-discovery-error.js";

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
   * answered, so a dead drive holds one of Node's file threads at most.
   * Without it a folder's entries are asked about a few at a time.
   */
  oneCallAtATime?: boolean;
}

/** One name in a folder that may be media, or a folder that holds some. */
interface FolderEntry extends NormalizedMediaPath {
  name: string;
  /** Whether the name has a media file's extension. */
  supported: boolean;
}

/** What an entry means to traversal, which passes over any `other`. */
type EntryKind = "folder" | "file" | "other";

/** What traversal has gathered so far. */
interface Listing {
  files: DiscoveredMediaFile[];
  /** Whether the drive would not say what one of its own entries is. */
  failedEntry: boolean;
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

  const listing: Listing = { files: [], failedEntry: false };
  await collect(root, platform, listing, options);
  if (listing.failedEntry) await assertStillListed(root.path, options.signal);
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
  const names = await readFolder(rootPath, signal);
  if (names.every(isSkippedEntry)) {
    throw traversalFailed(rootPath, new Error("Its entries are gone"));
  }
}

// Depth-first, one folder at a time: ordering comes from the final sort, not traversal.
async function collect(
  directory: NormalizedMediaPath,
  platform: PathPlatform,
  listing: Listing,
  options: DiscoverMediaFilesOptions,
) {
  const { signal, oneCallAtATime = false } = options;
  const entries: FolderEntry[] = [];
  for (const name of await readFolder(directory.path, signal)) {
    // Names Windows would alias to another path cannot get a trustworthy key.
    const child = isSkippedEntry(name)
      ? undefined
      : normalizeMediaPath(join(directory.path, name), platform);
    if (child) {
      const extension = extname(name).toLowerCase();
      const supported = SUPPORTED_EXTENSIONS.has(extension);
      entries.push({ ...child, name, supported });
    }
  }

  const kinds = await readEach(
    entries,
    (entry) => readEntryKind(entry, listing, signal),
    { oneCallAtATime },
  );
  for (const [index, { name, supported, ...child }] of entries.entries()) {
    if (kinds[index] === "folder") {
      await collect(child, platform, listing, options);
    } else if (kinds[index] === "file" && supported) {
      listing.files.push({ ...child, title: parse(name).name });
      options.onDiscovered?.(listing.files.length);
    }
  }
}

// Names alone take one call, whatever the drive. Asking for types too would
// make Node start one more for every entry at once, on a drive that leaves
// types out of its listings.
async function readFolder(
  path: string,
  signal?: AbortSignal,
): Promise<string[]> {
  try {
    return await callDrive(path, () => readdir(path), signal);
  } catch (error) {
    throw traversalFailed(path, error);
  }
}

// Links are followed only to files, and only when the name is worth it.
async function readEntryKind(
  { path, supported }: FolderEntry,
  listing: Listing,
  signal?: AbortSignal,
): Promise<EntryKind> {
  let type: Stats;
  try {
    type = await callDrive(path, () => lstat(path), signal);
  } catch (error) {
    if (error instanceof MediaDiscoveryError) throw error;
    listing.failedEntry = true;
    // Deleted since it was named.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "other";
    return supported ? "file" : readRefusedKind(path, signal);
  }
  if (type.isDirectory()) return "folder";
  if (type.isFile()) return "file";
  const isWantedLink = supported && type.isSymbolicLink();
  return isWantedLink && (await isFileLink(path, signal)) ? "file" : "other";
}

// A media file the drive refuses is listed, so its probe says why it cannot
// play. Anything else must prove it is no folder: a folder passed over in
// silence would turn every file in it missing.
async function readRefusedKind(
  path: string,
  signal?: AbortSignal,
): Promise<EntryKind> {
  try {
    await callDrive(path, () => readdir(path), signal);
    return "folder";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // Windows calls a file it has open itself, such as its page file, busy.
    if (code === "ENOTDIR" || code === "EBUSY") return "other";
    throw traversalFailed(path, error);
  }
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
