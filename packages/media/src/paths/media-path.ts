import { posix, win32 } from "node:path";

export type PathPlatform = "win32" | "posix";

export interface NormalizedMediaPath {
  /** Normalized absolute path shown to users, preserving original casing. */
  path: string;
  /** Platform-aware comparison key that decides whether two paths are the same. */
  pathKey: string;
}

/** A folder in a media root, with what finds the files below it by key. */
interface MediaFolder extends NormalizedMediaPath {
  /**
   * What the path key of every file below the folder starts with. Ends in the
   * separator, so `TV` never holds the files of `TV Shows`.
   */
  keyPrefix: string;
}

// A drive root (C:\) or a complete UNC share root (\\server\share\), excluding
// the \\?\ and \\.\ device namespaces.
const WINDOWS_ROOT = /^(?:[A-Za-z]:\\|\\\\(?![?.]\\)[^\\]+\\[^\\]+\\)$/;

// Win32 silently strips trailing dots and spaces, and ":" selects a data stream,
// so such components would alias another directory under a different key.
const AMBIGUOUS_WINDOWS_COMPONENT = /[. ]$|:/;

/** Selects identity rules for the OS whose filesystem the server actually scans. */
export function currentPathPlatform(): PathPlatform {
  return process.platform === "win32" ? "win32" : "posix";
}

/**
 * The path rules of the platform the catalog's paths were written on, so they
 * are taken apart the same way on any host.
 */
export function pathsOf(platform: PathPlatform) {
  return platform === "win32" ? win32 : posix;
}

/**
 * Lexically normalizes an absolute media path without touching the filesystem, so
 * missing or offline roots can still be registered. Returns undefined for input
 * that is not a fully qualified absolute path on the given platform.
 */
export function normalizeMediaPath(
  input: string,
  platform: PathPlatform,
): NormalizedMediaPath | undefined {
  if (input.length === 0 || input.includes("\0")) {
    return undefined;
  }

  return platform === "win32"
    ? normalizeWindowsPath(input)
    : normalizePosixPath(input);
}

/**
 * Gives the identity of a folder in a media root, or of the root itself, so
 * stored folder keys, catalog queries, and `mediaPathSegments` agree on which
 * files a folder holds. Folder paths may come from a request, so one that is
 * not absolute or not in the root is undefined.
 */
export function mediaFolderKey(
  rootPath: string,
  folderPath: string,
  platform: PathPlatform,
): MediaFolder | undefined {
  const root = normalizeMediaPath(rootPath, platform);
  const folder = normalizeMediaPath(folderPath, platform);
  if (root === undefined || folder === undefined) {
    return undefined;
  }
  const keyPrefix = folderPrefix(folder.pathKey, platform);
  return keyPrefix.startsWith(folderPrefix(root.pathKey, platform))
    ? { ...folder, keyPrefix }
    : undefined;
}

/**
 * Splits a normalized media path into its folder and file names below a
 * normalized root, so callers read the hierarchy without re-deriving platform
 * separators. Matches the root by the platform's identity rules and returns
 * undefined for any path that is not strictly below it.
 */
export function mediaPathSegments(
  rootPath: string,
  path: string,
  platform: PathPlatform,
): string[] | undefined {
  const prefix = folderPrefix(rootPath, platform);
  const head = path.slice(0, prefix.length);
  const matches =
    platform === "win32"
      ? head.toLowerCase() === prefix.toLowerCase()
      : head === prefix;
  if (!matches || path.length === prefix.length) {
    return undefined;
  }
  return path.slice(prefix.length).split(pathSeparator(platform));
}

// Ends a folder in one separator, which a bare drive or filesystem root already has.
function folderPrefix(folder: string, platform: PathPlatform): string {
  const separator = pathSeparator(platform);
  return folder.endsWith(separator) ? folder : folder + separator;
}

// Follows the catalog's platform rather than the host's, so tests cover both.
function pathSeparator(platform: PathPlatform): string {
  return platform === "win32" ? "\\" : "/";
}

// Rejects driveless, device, and aliasing paths so one directory has one identity key.
function normalizeWindowsPath(input: string): NormalizedMediaPath | undefined {
  const normalized = win32.normalize(input);
  const { root } = win32.parse(normalized);
  if (!WINDOWS_ROOT.test(root)) {
    return undefined;
  }

  const components = normalized.slice(root.length).split("\\");
  if (components.some((part) => AMBIGUOUS_WINDOWS_COMPONENT.test(part))) {
    return undefined;
  }

  const path = uppercaseDrive(stripTrailingSeparators(normalized, root, "\\"));
  return { path, pathKey: path.toLowerCase() };
}

// POSIX identity stays case-sensitive because the filesystem usually is.
function normalizePosixPath(input: string): NormalizedMediaPath | undefined {
  if (!posix.isAbsolute(input)) {
    return undefined;
  }

  const path = stripTrailingSeparators(posix.normalize(input), "/", "/");
  return { path, pathKey: path };
}

// Makes "C:\TV\" and "C:\TV" one root while keeping a bare root's separator.
function stripTrailingSeparators(
  path: string,
  root: string,
  separator: string,
): string {
  let end = path.length;
  while (end > root.length && path[end - 1] === separator) {
    end -= 1;
  }
  return path.slice(0, end);
}

// Displays drive letters consistently regardless of how the user typed them.
function uppercaseDrive(path: string): string {
  return /^[a-z]:/.test(path) ? path[0].toUpperCase() + path.slice(1) : path;
}
