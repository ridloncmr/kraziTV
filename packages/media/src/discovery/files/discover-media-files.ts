import type { Dirent } from "node:fs";
import { lstat, readdir, stat } from "node:fs/promises";
import { extname, join, parse } from "node:path";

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
   * answered, so a dead drive holds one of Node's file threads at most. Costs
   * one more call for each entry. Without it Node may ask for a whole folder's
   * entry types at once, on a drive that does not report them in its listing.
   */
  oneCallAtATime?: boolean;
}

/** One name in a folder, with its type unless that takes a call of its own. */
interface FolderEntry {
  name: string;
  type?: EntryType;
}

/** What traversal asks of an entry, without following a link. */
type EntryType = Pick<Dirent, "isDirectory" | "isFile" | "isSymbolicLink">;

/**
 * Failures that concern one entry, from a drive that did answer: it was deleted
 * meanwhile, or the system keeps it to itself.
 */
const ENTRY_ONLY_FAILURES = new Set(["ENOENT", "EACCES", "EPERM", "EBUSY"]);

/** What traversal has gathered so far. */
interface Listing {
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

  const listing: Listing = { files: [], leftOutEntry: false };
  await collect(root, platform, listing, options);
  if (listing.leftOutEntry) {
    await assertStillListed(root.path, options);
  }
  // An abort during the last filesystem call must still reject.
  throwIfCancelled(options.signal, root.path);
  return listing.files.sort((a, b) => compareOrdinal(a.pathKey, b.pathKey));
}

// The root itself may be a link because it was configured explicitly.
async function assertDirectory(path: string, signal?: AbortSignal) {
  throwIfCancelled(signal, path);
  let isDirectory: boolean;
  try {
    isDirectory = (await stat(path)).isDirectory();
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

// On a drive unmounted meanwhile every entry is gone, not one alone, and its
// empty mount folder usually stays, so the root must still name something.
async function assertStillListed(
  path: string,
  options: DiscoverMediaFilesOptions,
) {
  throwIfCancelled(options.signal, path);
  const entries = await readFolder(path, options);
  if (entries.every(({ name }) => isSkippedEntry(name))) {
    throw traversalFailed(path, new Error("Its entries are gone"));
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
  throwIfCancelled(signal, directory.path);
  for (const entry of await readFolder(directory.path, options)) {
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

    const type = entry.type ?? (await readEntryType(child.path, signal));
    if (type === undefined) {
      listing.leftOutEntry = true;
      continue;
    }

    if (type.isDirectory()) {
      await collect(child, platform, listing, options);
    } else if (
      SUPPORTED_EXTENSIONS.has(extname(entry.name).toLowerCase()) &&
      (type.isFile() ||
        (type.isSymbolicLink() && (await isFileLink(child.path, signal))))
    ) {
      listing.files.push({ ...child, title: parse(entry.name).name });
      options.onDiscovered?.(listing.files.length);
    }
  }
}

// Names alone take one call, whatever the drive. Asking for types may start one
// more for every entry, and Node rejects while the others are still under way.
async function readFolder(
  path: string,
  { oneCallAtATime = false }: DiscoverMediaFilesOptions,
): Promise<FolderEntry[]> {
  try {
    if (oneCallAtATime) {
      return (await readdir(path)).map((name) => ({ name }));
    }
    const entries = await readdir(path, { withFileTypes: true });
    return entries.map((entry) => ({ name: entry.name, type: entry }));
  } catch (error) {
    throw traversalFailed(path, error);
  }
}

// An entry that alone cannot be read is left out, because a listing that
// carries types never asks about it and so never fails on it. Traversal then
// checks that the root itself is still there.
async function readEntryType(
  path: string,
  signal?: AbortSignal,
): Promise<EntryType | undefined> {
  throwIfCancelled(signal, path);
  try {
    return await lstat(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== undefined && ENTRY_ONLY_FAILURES.has(code)) {
      return undefined;
    }
    throw traversalFailed(path, error);
  }
}

// Only file links are followed; dangling links are skipped like absent files.
async function isFileLink(path: string, signal?: AbortSignal) {
  throwIfCancelled(signal, path);
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ELOOP") {
      return false;
    }
    throw traversalFailed(path, error);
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

// Wraps OS errors so callers see one discovery failure type.
function traversalFailed(path: string, cause: unknown) {
  return new MediaDiscoveryError(
    "traversal_failed",
    `Could not read media path: ${path}`,
    path,
    { cause },
  );
}
