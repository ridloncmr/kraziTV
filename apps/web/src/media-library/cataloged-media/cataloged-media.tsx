import { useRef, type ReactNode } from "react";
import { FIND_BREAKS_LABEL } from "../../break-finder/find-breaks/find-breaks-words.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { displayCount } from "../../controls/formatting/display-count.js";
import { displayDuration } from "../../controls/formatting/display-duration.js";
import { fileName } from "../../controls/formatting/file-name.js";
import { Pager, scrollToListStart } from "../../controls/pager/pager.js";
import { RowMenu } from "../../controls/popups/row-menu.js";
import { withIds } from "../../controls/selection/id-selection.js";
import { useRangeToggle } from "../../controls/selection/use-range-toggle.js";
import type { MediaRoot } from "../../http/contracts/media.js";
import { AVAILABILITY_LABELS } from "../../media-availability/availability-label.js";
import { emptyFolderWords } from "../../media-folders/empty-folder.js";
import { FolderPath } from "../../media-folders/folder-path.js";
import { FolderRows } from "../../media-folders/folder-rows.js";
import type { FolderStep } from "../../media-folders/folder-step.js";
import { useStrayClickGuard } from "../../media-folders/use-stray-click-guard.js";
import { matchStateLabel } from "../content-metadata/match-state-label.js";
import type { MediaLibraryDialog } from "../media-library-dialogs.js";
import {
  PAGE_SIZE,
  type CatalogView,
  type useCatalogBrowsing,
} from "./use-catalog-browsing.js";
import { useFindBreaks } from "./use-find-breaks.js";

/**
 * The cataloged media list with its search, filter, pager, and selection
 * actions, as every file at once or one folder at a time. The page owns what
 * is shown and chosen, so both outlive the rows on screen.
 */
export function CatalogedMedia({
  browsing,
  roots,
  chosen,
  onChosen,
  reviewCount,
  suggestionCount,
  onDialog,
}: {
  browsing: ReturnType<typeof useCatalogBrowsing>;
  /** The listed roots, where Folders starts; undefined while they are read. */
  roots: readonly MediaRoot[] | undefined;
  /** The chosen items, on any page or in any folder. */
  chosen: ReadonlySet<string>;
  onChosen: (chosen: ReadonlySet<string>) => void;
  /** How many Review matches steps wait. */
  reviewCount: number;
  /** How many files wait with a suggested type. */
  suggestionCount: number;
  onDialog: (dialog: MediaLibraryDialog) => void;
}) {
  const { filtersInUse, folder, page, steps } = browsing;
  const findBreaks = useFindBreaks(chosen, onChosen);
  const list = useRef<HTMLDivElement>(null);
  const path = useRef<HTMLElement>(null);
  const dropStrayClick = useStrayClickGuard(page);
  const inFolders = browsing.view === "folders" && !browsing.narrowed;
  const atRoots = inFolders && folder === undefined;
  const items = atRoots ? [] : (page?.items ?? []);
  const folders = atRoots
    ? (roots ?? []).map((root) => ({
        mediaRootId: root.id,
        name: root.path,
        path: root.path,
        itemCount: root.matchCounts.items,
        clipType: root.clipType,
      }))
    : folder
      ? (page?.folders ?? []).map((below) => ({
          ...below,
          mediaRootId: folder.mediaRootId,
        }))
      : [];
  const range = useRangeToggle(
    items.map((item) => item.id),
    (id) => chosen.has(id),
    (ids, on) => onChosen(withIds(chosen, ids, on)),
  );
  /** Shows another level from its first row, keeping focus in the list. */
  function open(next: readonly FolderStep[]) {
    if (list.current && path.current)
      scrollToListStart(list.current, path.current);
    path.current?.focus({ preventScroll: true });
    browsing.setSteps(next);
  }
  /** Opens a folder in the level on screen, unless that level is already being replaced. */
  function openBelow({ mediaRootId, name, path }: FolderStep) {
    if (atRoots || browsing.current)
      open([...steps, { mediaRootId, name, path }]);
  }
  /** Says why no row is on screen, or nothing while the rows are being read. */
  function emptyWords(): ReactNode {
    if (atRoots)
      return (
        roots?.length === 0 &&
        "No media roots yet. Add one above to browse its folders."
      );
    if (browsing.emptyFolder)
      return emptyFolderWords(browsing.emptyFolder, steps.length);
    // The page before stays while the next loads, and its total says nothing
    // about the search and filter now in use.
    if (!browsing.current || page?.total !== 0) return null;
    const where = folder ? " in this folder" : "";
    if (browsing.settledSearch)
      return `No cataloged media${where} matches this search.`;
    if (filtersInUse > 0)
      return `No cataloged media${where} matches these filters.`;
    return "The catalog is empty. Scan an enabled media root to discover media.";
  }
  const empty = emptyWords();
  return (
    <>
      <div className="sticky-list-header">
        <h2>
          Cataloged media
          {/* A level's total counts its folders too, so only a list of files shows one. */}
          {!inFolders && page && (
            <>
              {" "}
              <small>({displayCount(page.total)})</small>
            </>
          )}
        </h2>
        <label className="search-field">
          Find media
          <input
            type="search"
            value={browsing.search}
            placeholder="Title or path"
            onChange={(event) => browsing.setSearch(event.target.value)}
          />
        </label>
        <div className="list-toolbar">
          <label className="view-field">
            View
            <select
              value={browsing.view}
              onChange={(event) =>
                browsing.setView(event.target.value as CatalogView)
              }
            >
              <option value="files">All files</option>
              <option value="folders">Folders</option>
            </select>
          </label>
          {/* Takes focus when the last suggestion was answered, which disables the button it needs. */}
          <div
            tabIndex={-1}
            className="row-actions filter-actions"
            role="group"
            aria-label="Matches"
          >
            <button onClick={() => onDialog({ kind: "filter" })}>
              {filtersInUse > 0 ? `Filter (${filtersInUse})…` : "Filter…"}
            </button>
            <button
              disabled={reviewCount === 0}
              onClick={() => onDialog({ kind: "review" })}
            >
              Review matches ({reviewCount})
            </button>
            <button
              disabled={suggestionCount === 0}
              onClick={() => onDialog({ kind: "suggestions" })}
            >
              Review suggestions ({displayCount(suggestionCount)})…
            </button>
          </div>
          {page && !atRoots && (
            <Pager
              offset={browsing.offset}
              limit={PAGE_SIZE}
              total={page.total}
              list={list}
              onChange={browsing.setOffset}
            />
          )}
          {/* Takes focus when a dialog or Find breaks used up the selection its button needs. */}
          <div
            tabIndex={-1}
            className="row-actions"
            role="group"
            aria-label="Selected media"
          >
            <button
              disabled={chosen.size === 0}
              onClick={() =>
                onDialog({
                  kind: "type",
                  subject: { kind: "items", mediaItemIds: [...chosen] },
                })
              }
            >
              Type…
            </button>
            <button
              ref={findBreaks.button}
              disabled={chosen.size === 0}
              onClick={findBreaks.ask}
            >
              {FIND_BREAKS_LABEL}
            </button>
            <button
              disabled={chosen.size === 0}
              onClick={() =>
                onDialog({
                  kind: "remove",
                  subject: { kind: "items", mediaItemIds: [...chosen] },
                })
              }
            >
              Delete…
            </button>
            <button
              disabled={chosen.size === 0}
              onClick={() => onChosen(new Set())}
            >
              Clear selection
            </button>
          </div>
        </div>
        {/* In view with its button, which opens no dialog to answer in. */}
        <RequestFeedback
          loading={findBreaks.pending}
          error={findBreaks.error}
          message={findBreaks.message}
        />
        {browsing.view === "folders" && (
          <FolderPath ref={path} steps={steps} onOpen={open} />
        )}
      </div>
      {empty && <p className="empty-state">{empty}</p>}
      {folders.length + items.length > 0 && (
        <div
          ref={list}
          className="table-scroll"
          aria-busy={!atRoots && browsing.loading}
          onClickCapture={dropStrayClick}
        >
          <table>
            <thead>
              {items.length > 0 ? (
                <tr>
                  <th className="narrow-column">Select</th>
                  <th>Title / path</th>
                  <th>Availability</th>
                  <th>Duration</th>
                  <th>Match</th>
                </tr>
              ) : (
                <tr>
                  <th colSpan={2}>Folder</th>
                  <th colSpan={2}>Cataloged files</th>
                  <th>Type</th>
                </tr>
              )}
            </thead>
            <tbody>
              <FolderRows
                folders={folders}
                onOpen={openBelow}
                actions={(folder) => (
                  // Says folder, since a media root's row above the list has a menu too.
                  <RowMenu
                    label={`Folder actions for ${folder.name}`}
                    items={[
                      {
                        label: `${FIND_BREAKS_LABEL}…`,
                        // Only a media root's row can hold none, before its first scan.
                        disabled: folder.itemCount === 0,
                        onSelect: () =>
                          onDialog({
                            kind: "breaks",
                            files: {
                              kind: "folder",
                              folderRootId: folder.mediaRootId,
                              folderPath: folder.path,
                            },
                            path: folder.path,
                          }),
                      },
                      {
                        label: "What's in this folder…",
                        onSelect: () =>
                          onDialog({
                            kind: "type",
                            subject: { kind: "folder", ...folder },
                          }),
                      },
                    ]}
                  />
                )}
              />
              {items.map((item) => (
                <tr
                  key={item.id}
                  className={`clickable-row${chosen.has(item.id) ? " selected-row" : ""}`}
                  {...range.row(item.id)}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${item.title}`}
                      checked={chosen.has(item.id)}
                      onChange={range.checkbox(item.id)}
                    />
                  </td>
                  <td>
                    {item.title}
                    {/* The file alone; Details shows the whole path, and why a file could not be read. */}
                    <small className="secondary path-cell">
                      {fileName(item.path)}
                    </small>
                  </td>
                  <td>{AVAILABILITY_LABELS[item.status]}</td>
                  <td>{displayDuration(item.durationMs)}</td>
                  <td>
                    <div className="match-cell">
                      <span>{matchStateLabel(item)}</span>
                      <button
                        aria-label={`Details for ${item.title}`}
                        onClick={() => onDialog({ kind: "details", item })}
                      >
                        Details…
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
