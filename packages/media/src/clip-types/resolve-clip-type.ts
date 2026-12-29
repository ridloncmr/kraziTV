import { posix, win32 } from "node:path";

import { mediaPathSegments, type PathPlatform } from "../paths/media-path.js";
import type { ClipType } from "./clip-type.js";

/** A folder, or a media root itself, whose clip type the owner set. */
export interface TypedFolder {
  path: string;
  clipType: ClipType;
}

/**
 * The effective clip type of one file: its own type, else its closest typed
 * folder's, else `show`. The server writes types for thousands of files at
 * once, so it applies the own type itself and shares each folder's answer from
 * `resolveFolderClipType`; which folder wins is decided only here, so stored
 * types and suggestions never disagree. Takes normalized paths, and the typed
 * folders of the file's media root in any order.
 */
export function resolveClipType(
  file: { path: string; ownType: ClipType | null },
  typedFolders: readonly TypedFolder[],
  platform: PathPlatform,
): ClipType {
  if (file.ownType !== null) return file.ownType;

  let clipType: ClipType = "show";
  let closestDepth = Infinity;
  for (const folder of typedFolders) {
    const depth = mediaPathSegments(folder.path, file.path, platform)?.length;
    if (depth !== undefined && depth < closestDepth) {
      clipType = folder.clipType;
      closestDepth = depth;
    }
  }
  return clipType;
}

/**
 * The effective clip type of a folder, or of a media root itself: the type a
 * file put directly in it would take. It asks for exactly that, so a folder
 * can never read as something its own files are not.
 */
export function resolveFolderClipType(
  folderPath: string,
  typedFolders: readonly TypedFolder[],
  platform: PathPlatform,
): ClipType {
  const paths = platform === "win32" ? win32 : posix;
  return resolveClipType(
    { path: paths.join(folderPath, "file"), ownType: null },
    typedFolders,
    platform,
  );
}
