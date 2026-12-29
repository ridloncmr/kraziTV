import {
  currentPathPlatform,
  derivePathHints,
  mediaPathSegments,
  type PathHints,
  type PathPlatform,
} from "@krazitv/media";

// About 20 MB at some 400 bytes each, and more than twice the files of a
// 20,000-file catalog.
const REMEMBERED_LIMIT = 50_000;

// Hints by root path and file path. They depend on nothing else, so an entry is
// never stale: a renamed or moved file has a new key, and its old key is merely
// unused until the next clear.
const remembered = new Map<string, Readonly<PathHints> | undefined>();

/**
 * Reads a cataloged file's path hints, or undefined when the path is not below
 * the root. Media Library polls counts that need the hints of every file, and
 * parsing is their slowest part, so each path is parsed once and shared by all
 * of them; the memory is cleared whole when full, dropping keys of files since
 * moved.
 */
export function rememberedPathHints(
  rootPath: string,
  path: string,
  platform: PathPlatform = currentPathPlatform(),
): Readonly<PathHints> | undefined {
  const key = `${platform}\u0000${rootPath}\u0000${path}`;
  if (remembered.has(key)) return remembered.get(key);
  const segments = mediaPathSegments(rootPath, path, platform);
  const hints = segments && derivePathHints(segments);
  if (remembered.size >= REMEMBERED_LIMIT) remembered.clear();
  remembered.set(key, hints);
  return hints;
}
