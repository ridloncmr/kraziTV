import type { ClipType, ClipTypeEvidence } from "@krazitv/media";

/** What makes one group of suggestions, and how a request names it again. */
export interface SuggestionGroupRef {
  mediaRootId: string;
  evidence: ClipTypeEvidence["kind"];
  /** The folder whose name was the evidence, else the one the files are in. */
  folder: string;
  /** Files kraziTV is less sure of form a group of their own, which starts unticked. */
  startsTicked: boolean;
}

/** A file kraziTV suggests a type for, with what helps the owner judge it. */
interface SuggestedFile {
  mediaItemId: string;
  title: string;
  path: string;
  durationMs: number | null;
}

/** Files suggested as the same type for the same reason in the same folder. */
export interface SuggestionGroup extends SuggestionGroupRef {
  clipType: ClipType;
  /** Shortest first; a file of unknown length comes last. */
  files: SuggestedFile[];
}

/** One page of the list of suggestions, whose files are counted one by one. */
export interface SuggestionPage {
  /** Each group with a file on the page, holding only those files. */
  groups: (SuggestionGroup & {
    /** How many files the whole group has, on every page. */
    fileCount: number;
  })[];
  /** Every suggested file, so it is also the count shown to the owner. */
  total: number;
  /**
   * Changes whenever the files, their order, or a folder's spelling does on any
   * page; an answer sends it back.
   */
  fingerprint: string;
}

/**
 * The files of one group an owner accepts or declines: those listed, or, with
 * no list, every one but the exceptions, whether a page showed it or not.
 */
export interface SuggestionSelection extends SuggestionGroupRef {
  mediaItemIds?: string[] | undefined;
  exceptMediaItemIds?: string[] | undefined;
}

/** What an owner accepts or declines, and the list they were looking at. */
export interface SuggestionAnswer {
  /** The `SuggestionPage.fingerprint` of the list the selections were made on. */
  fingerprint: string;
  selections: SuggestionSelection[];
}

/** What a type write changed among cataloged files. */
export interface ClipTypeRewrite {
  /** How many now have another effective type. */
  changedCount: number;
  /** Those that became a clip or stopped being one, which programming may pass over. */
  clipChangedIds: string[];
}

/** A type to store for one folder of a media root, or for the root itself. */
export interface FolderType {
  mediaRootId: string;
  path: string;
  pathKey: string;
  clipType: ClipType;
}
