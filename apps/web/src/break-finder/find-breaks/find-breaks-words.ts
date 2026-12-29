import { displayCount } from "../../controls/formatting/display-count.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import { ApiError } from "../../http/api-error.js";
import type { AskedFilesCount } from "../../http/contracts/break-scan.js";

// Every word that asking for many files at once shows, in Break Finder, Media
// Library, and Collection Properties. "Scan" names only reading media folders.

export const FIND_BREAKS_LABEL = "Find breaks";
export const CHECK_LIBRARY_LABEL = "Check the whole library";
export const CHAPTER_MARKS_LABEL =
  "Also check shows and movies that have chapter marks";

/**
 * Follows what asking did, in a program that cannot show the work itself or
 * that it is paused, when nothing asked for starts.
 */
export const SEE_BREAK_FINDER =
  "Break Finder shows how far it is, and whether it is paused.";

/** Answers a press on **Find breaks** while the one before is still being sent. */
export const STILL_ASKING = `kraziTV is still taking the files you asked for. Wait a moment, then press ${FIND_BREAKS_LABEL} again for any others.`;

/** Says how many files are left to check while the box is not ticked. */
export function leftToCheckWords({
  fileCount,
  chapterMarkFileCount,
}: AskedFilesCount): string {
  if (fileCount > 0)
    return `${filesWords(fileCount)} ${fileCount === 1 ? "is" : "are"} left to check.`;
  return chapterMarkFileCount > 0
    ? "Only files that have chapter marks are left to check."
    : "Nothing is left to check. Files that the last media scan couldn't find or read are left out.";
}

/**
 * Says how many files ticking the box adds, and that they lose nothing without
 * it. Until every file's chapter marks were looked for, that is only the least
 * it can be; with none known yet, no number is given, since "at least 0" says
 * nothing.
 */
export function chapterMarkWords({
  chapterMarkFileCount,
  unreadChapterFileCount,
}: AskedFilesCount): string {
  if (chapterMarkFileCount > 0) {
    const atLeast = unreadChapterFileCount > 0 ? "at least " : "";
    const have =
      chapterMarkFileCount === 1 ? "It already has" : "They already have";
    return `Adds ${atLeast}${filesWords(chapterMarkFileCount)}. ${have} breaks, at the chapter marks.`;
  }
  return unreadChapterFileCount > 0
    ? `kraziTV hasn't looked for chapter marks in ${displayCount(unreadChapterFileCount)} of these files yet, so it can't say how many this adds.`
    : "Adds no files.";
}

/** Says what asking did, by how many files the server took. */
export function askedFilesWords(fileCount: number): string {
  return fileCount === 0
    ? "Nothing was left to check."
    : `Asked kraziTV to look for breaks in ${filesWords(fileCount)}.`;
}

/** Says what asking for picked files did, and how many of them were left out. */
export function askedSelectionWords(
  selectedCount: number,
  fileCount: number,
): string {
  if (fileCount === 0)
    return "The last media scan couldn't find or read the files you selected, so they can't be checked for breaks.";
  const leftOut = selectedCount - fileCount;
  return [
    askedFilesWords(fileCount),
    ...(leftOut > 0
      ? [
          `${filesWords(leftOut)} couldn't be found or read by the last media scan, so ${leftOut === 1 ? "it is" : "they are"} left out.`,
        ]
      : []),
    SEE_BREAK_FINDER,
  ].join(" ");
}

/**
 * Words a refusal that means what was asked for has left kraziTV meanwhile, and
 * passes any other error on as it is.
 */
export function askingError(error: Error | undefined): Error | undefined {
  if (!(error instanceof ApiError)) return error;
  switch (error.code) {
    case "media_root_not_found":
      return new Error("This media root was deleted from kraziTV.");
    case "media_collection_not_found":
      return new Error("This collection no longer exists.");
    case "media_item_not_found":
      return new Error(
        "Some of the selected files are no longer in the catalog. Clear the selection, click Refresh, and select them again.",
      );
    default:
      return error;
  }
}
