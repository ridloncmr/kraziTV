import { useState } from "react";
import { ApiError } from "../../http/api-error.js";
import type {
  MediaFilter,
  MediaFolderRef,
} from "../../http/contracts/media.js";
import { keysInUse } from "../../catalog-filter/catalog-filter-dialog.js";
import { useMediaItemPage } from "../../media-search/use-media-item-page.js";

/** How many rows the cataloged media list shows at once. */
export const PAGE_SIZE = 50;

/** How the cataloged media list is laid out: every file, or one folder at a time. */
export type CatalogView = "files" | "folders";

/** One folder on the way down from a media root, by the name its row showed. */
export interface FolderStep extends MediaFolderRef {
  name: string;
}

// What the server answers for a folder that holds no cataloged file, and for
// one whose media root was deleted while it was open.
const EMPTY_FOLDER_CODES = new Set([
  "folder_not_found",
  "media_root_not_found",
]);

/**
 * What the cataloged media list shows: its search, filter, view, and open
 * folder, with the page of rows they give. All of it is transient desktop
 * shell state. The open folder is kept as the steps taken to reach it, so the
 * path along the top never has to take a server path apart, and it is still
 * open after a look at All files.
 */
export function useCatalogBrowsing(visible: boolean) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<MediaFilter>({});
  const [view, setView] = useState<CatalogView>("files");
  const [steps, setSteps] = useState<readonly FolderStep[]>([]);
  const folder = view === "folders" ? steps.at(-1) : undefined;
  const media = useMediaItemPage(search, PAGE_SIZE, visible, {
    filter,
    folder,
  });
  const failure =
    folder && media.error instanceof ApiError ? media.error.code : undefined;
  const emptyFolder = failure !== undefined && EMPTY_FOLDER_CODES.has(failure);
  const filtersInUse = keysInUse(filter);
  const narrowed = media.search !== "" || filtersInUse > 0;
  // Rows left on screen while others are read must not pass for them: a level
  // may follow only another level, and a list of files only one from the same
  // folder. In a folder, none stay once the read has failed.
  const keepable =
    folder && !narrowed
      ? media.data?.folders !== undefined
      : !media.data?.folders && media.dataFolder === folder;
  const unread =
    !media.current && (!keepable || (folder && media.error !== undefined));
  return {
    search,
    setSearch,
    /** The search last sent to the server, which typing may have moved past. */
    settledSearch: media.search,
    filter,
    setFilter,
    filtersInUse,
    /** Whether a search or filter lists matching files instead of folders. */
    narrowed,
    view,
    setView,
    steps,
    setSteps,
    /** The open folder; undefined at the media roots and in All files. */
    folder,
    /** Why the open folder has nothing to list, when that is not a failure. */
    emptyFolder: emptyFolder ? failure : undefined,
    page: emptyFolder || unread ? undefined : media.data,
    /** Whether `page` is the one asked for, not the one it replaces. */
    current: media.current,
    loading: media.loading,
    error: emptyFolder ? undefined : media.error,
    offset: media.offset,
    setOffset: media.setOffset,
    refresh: media.refresh,
  };
}
