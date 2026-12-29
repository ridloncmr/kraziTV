// Wire shapes of `/media-items/clip-type-suggestions`: the types kraziTV suggests, and the owner's answers.
import type { ClipType } from "./media.js";

/** What makes one group of suggestions, and how an answer names it again. */
export interface SuggestionGroupRef {
  mediaRootId: string;
  evidence:
    "folder_name" | "extra" | "short" | "season_zero" | "no_episode_number";
  /** The folder whose name was the evidence, else the one the files are in. */
  folder: string;
  /** False where the files may be real episodes, so the owner opts in. */
  startsTicked: boolean;
}

/** Files suggested as one type for one reason, holding only those on the page read. */
export interface SuggestionGroup extends SuggestionGroupRef {
  clipType: ClipType;
  /** How many files the group has on every page. */
  fileCount: number;
  /** Shortest first. */
  files: {
    mediaItemId: string;
    title: string;
    path: string;
    durationMs: number | null;
  }[];
}

/** One page of suggestions, paged by file. `total` counts files and equals the `/count` route's. */
export interface SuggestionPage {
  groups: SuggestionGroup[];
  total: number;
  /** Changes whenever the files, their order, or a folder's spelling does on any page. */
  fingerprint: string;
}

/**
 * The files of a group an answer reaches: those listed, or every one but the
 * exceptions. Only an answer with neither list can type the group's folder.
 */
export interface SuggestionSelection extends SuggestionGroupRef {
  mediaItemIds?: string[];
  exceptMediaItemIds?: string[];
}

/**
 * What the owner accepts or declines. When the list no longer has this
 * fingerprint, the server settles only files listed one by one.
 */
export interface SuggestionAnswer {
  fingerprint: string;
  selections: SuggestionSelection[];
}
