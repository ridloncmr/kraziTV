import { ApiError } from "../http/api-error.js";

/** Why the server has nothing to list for an open folder, when that is not a failure. */
type EmptyFolder = "folder_not_found" | "media_root_not_found";

/**
 * Tells a folder with nothing in it from a read that failed: the server
 * refuses one that holds no cataloged file, and one whose media root was
 * deleted while it was open.
 */
export function emptyFolderOf(
  error: Error | undefined,
): EmptyFolder | undefined {
  if (!(error instanceof ApiError)) return undefined;
  return error.code === "folder_not_found" ||
    error.code === "media_root_not_found"
    ? error.code
    : undefined;
}

/** Says why the open folder lists nothing, and where to go; `depth` counts the steps to it, its media root included. */
export function emptyFolderWords(empty: EmptyFolder, depth: number): string {
  if (empty === "media_root_not_found")
    return "This media root was deleted from kraziTV. Choose Media roots above to see the others.";
  return depth === 1
    ? "This media root has no cataloged files yet. Scan it to look for some."
    : "This folder has no cataloged files any more. Choose a folder in the path above to go back.";
}
