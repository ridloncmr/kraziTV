import { CLIP_TYPE_LABELS } from "../../clip-types/clip-type-label.js";
import { displayCount } from "../../controls/formatting/display-count.js";
import { ApiError } from "../../http/api-error.js";
import type {
  CatalogFolder,
  ClipType,
  MediaFolderRef,
} from "../../http/contracts/media.js";

/** What a type is set on: one folder, a media root included, or chosen files. */
export type TypeSubject =
  | ({ kind: "folder" } & MediaFolderRef &
      Pick<CatalogFolder, "itemCount" | "clipType">)
  | { kind: "items"; mediaItemIds: string[] };

/** Says how many files a type set now reaches, before the owner sets it. */
export function reachWords(subject: TypeSubject): string {
  if (subject.kind === "items")
    return `Sets the type of the ${files(subject.mediaItemIds.length)} you selected.`;
  return subject.itemCount === 0
    ? "It holds no cataloged files yet."
    : `Reaches the ${files(subject.itemCount)} in it, at every level below. A file or folder inside it that has a type of its own keeps it.`;
}

/**
 * Reports a saved type: what was set, then how many files changed. The two
 * can differ, since a file may already have had the type or keep its own.
 */
export function savedTypeWords(
  subject: TypeSubject,
  clipType: ClipType | null,
  changedCount: number,
): string {
  const what =
    subject.kind === "folder"
      ? subject.path
      : files(subject.mediaItemIds.length);
  const set =
    clipType === null
      ? `Set ${what} to the same type as ${subject.kind === "items" && subject.mediaItemIds.length > 1 ? "their folders" : "its folder"}.`
      : `Set ${what} to ${CLIP_TYPE_LABELS[clipType]}.`;
  return `${set} ${changedCount === 0 ? "No file" : files(changedCount)} changed type.`;
}

/**
 * Words the refusals a type write can meet, which all mean the catalog moved
 * on while the dialog was open, or returns undefined for any other error.
 */
export function goneWords(error: Error | undefined): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  switch (error.code) {
    case "media_root_not_found":
    case "folder_not_found":
      return "This folder is no longer in the catalog. Close this and click Refresh.";
    case "media_item_not_found":
      return "Some of the selected files are no longer in the catalog. Close this, clear the selection, and select them again.";
    default:
      return undefined;
  }
}

// Counts files with grouped digits and the right plural.
function files(count: number): string {
  return `${displayCount(count)} ${count === 1 ? "file" : "files"}`;
}
