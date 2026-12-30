import { useEffect, useMemo, useRef, useState } from "react";
import { displayCount } from "../../controls/formatting/display-count.js";
import {
  CatalogFilterDialog,
  keysInUse,
} from "../../catalog-filter/catalog-filter-dialog.js";
import { displayDuration } from "../../controls/formatting/display-duration.js";
import { lastPageOffset } from "../../controls/pager/last-page-offset.js";
import { Pager } from "../../controls/pager/pager.js";
import { holdEnter } from "../../controls/search-field/hold-enter.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { useRangeToggle } from "../../controls/selection/use-range-toggle.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import type { ProgramId } from "../../desktop/contracts.js";
import type {
  MediaFilter,
  MediaItem,
  MediaItemPage,
  MediaRoot,
} from "../../http/contracts/media.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import { useMediaItemPage } from "../../media-search/use-media-item-page.js";
import { fileNote } from "../../media-availability/availability-label.js";

const PAGE_SIZE = 50;

/**
 * Picks catalog media in bulk: checked items across pages, or every match of
 * the current search and filter at once. The **Filter** dialog is the one
 * Media Library's cataloged media uses, so both narrow the catalog the same
 * way. The server leaves draft members out of results and counts, so an
 * addition never duplicates a member. **Add all** of more than the owner can
 * see on one page confirms first, naming the count and the collection, so a
 * blank search never adds the whole catalog by accident.
 */
export function CatalogPicker({
  collectionName,
  memberIds,
  visible,
  onAdd,
  openProgram,
}: {
  /** Names the collection in the Add all confirmation. */
  collectionName: string;
  memberIds: ReadonlySet<string>;
  visible: boolean;
  onAdd: (media: MediaItem[]) => void;
  /** Opens Media Library, where an empty catalog is filled. */
  openProgram: (id: ProgramId) => void;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<MediaFilter>({});
  const [filtering, setFiltering] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const filtersInUse = keysInUse(filter);
  // Only the filter dialog lists media roots, so they are read while it is open.
  const roots = useResource<MediaRoot[]>(
    filtering ? "/media-roots" : null,
    visible,
  );
  // Sorted so reordering members never changes the request and refetches.
  const excludeIds = useMemo(() => [...memberIds].sort(), [memberIds]);
  const results = useMediaItemPage(search, PAGE_SIZE, visible, {
    excludeIds,
    filter,
  });
  const [picked, setPicked] = useState<ReadonlyMap<string, MediaItem>>(
    new Map(),
  );
  const matches = useMutation();
  const [overflow, setOverflow] = useState<Error>();
  const [confirming, setConfirming] = useState(false);
  // The previous page stays shown while the next loads, so drop media added since.
  const items = (results.data?.items ?? []).filter(
    (item) => !memberIds.has(item.id),
  );
  const total = results.data?.total ?? 0;
  // Until the page answers the search and filter now in use, its total counts
  // other files than the ones Add all would ask for.
  const canAddAll = results.current && total > 0 && !matches.pending;
  const { offset, setOffset } = results;
  // Adding the last rows of the final page leaves the offset past the end.
  useEffect(() => {
    if (results.data && offset > 0 && offset >= total)
      setOffset(lastPageOffset(total, PAGE_SIZE));
  }, [results.data, offset, total, setOffset]);
  const pagePicked =
    items.length > 0 && items.every((item) => picked.has(item.id));
  // Why the picker shows nothing when the owner narrowed it; undefined when
  // the catalog itself is empty, which has a next step instead of a reason.
  const narrowed = results.search
    ? "No cataloged media outside this collection matches this search."
    : filtersInUse > 0
      ? "No cataloged media outside this collection matches these filters."
      : memberIds.size > 0
        ? "Every cataloged item is already in this collection."
        : undefined;
  // Results arrive a page at a time, so Shift ranges stay within this page.
  const range = useRangeToggle(
    items.map((item) => item.id),
    (id) => picked.has(id),
    (ids, on) =>
      pick(
        items.filter((item) => ids.includes(item.id)),
        on,
      ),
  );

  /** Checks or unchecks items while keeping picks made on other pages. */
  function pick(media: MediaItem[], on: boolean) {
    const next = new Map(picked);
    for (const item of media) {
      if (on) next.set(item.id, item);
      else next.delete(item.id);
    }
    setPicked(next);
  }

  /** Hands media to the draft and clears the picks it consumed. */
  function add(media: MediaItem[]) {
    setOverflow(undefined);
    onAdd(media);
    setPicked(new Map());
  }

  /** Adds every match in one step, refusing a capped response rather than adding part of it. */
  function addAllMatches() {
    setConfirming(false);
    void matches.run<MediaItemPage>(
      "/media-items/matches",
      "POST",
      { q: results.search, excludeIds, filter },
      (page) => {
        if (page.total > page.items.length)
          setOverflow(
            new Error(
              `${displayCount(page.total)} items match; narrow the search or filters to add them all at once.`,
            ),
          );
        else add(page.items);
      },
    );
  }

  return (
    <fieldset className="collection-pane">
      <legend>Add from catalog</legend>
      <label className="search-field">
        Find media
        <input
          type="search"
          value={search}
          placeholder="Title or folder path"
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={holdEnter}
        />
      </label>
      <div className="list-toolbar">
        <button type="button" onClick={() => setFiltering(true)}>
          {filtersInUse > 0 ? `Filter (${filtersInUse})…` : "Filter…"}
        </button>
      </div>
      <div className="row-actions">
        <button
          disabled={picked.size === 0}
          onClick={() => add([...picked.values()])}
        >
          Add selected ({picked.size})
        </button>
        <button
          disabled={!canAddAll}
          onClick={() =>
            total > PAGE_SIZE ? setConfirming(true) : addAllMatches()
          }
        >
          Add all ({displayCount(total)})
        </button>
        <button
          disabled={picked.size === 0}
          onClick={() => setPicked(new Map())}
        >
          Clear selection
        </button>
      </div>
      <RequestFeedback
        loading={matches.pending}
        error={overflow ?? matches.error ?? results.error}
      />
      {results.data && (
        <Pager
          offset={results.offset}
          limit={PAGE_SIZE}
          total={total}
          list={list}
          onChange={results.setOffset}
        />
      )}
      {/* The page before stays while the next loads, and its total says
          nothing about the filter now in use. */}
      {results.current &&
        total === 0 &&
        (narrowed ? (
          <p className="empty-state">{narrowed}</p>
        ) : (
          <div className="empty-state">
            <p>The catalog is empty. Scan a media root in Media Library.</p>
            <button type="button" onClick={() => openProgram("media")}>
              Open Media Library
            </button>
          </div>
        ))}
      {items.length > 0 && (
        <div ref={list} className="table-scroll" aria-busy={results.loading}>
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Select this page"
                    checked={pagePicked}
                    onChange={() => pick(items, !pagePicked)}
                  />
                </th>
                <th>Title / path</th>
                <th>Duration</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr
                  key={item.id}
                  className={`clickable-row${picked.has(item.id) ? " selected-row" : ""}`}
                  {...range.row(item.id)}
                >
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${item.title}`}
                      checked={picked.has(item.id)}
                      onChange={range.checkbox(item.id)}
                    />
                  </td>
                  <td>
                    {item.title}
                    <small className="secondary path-cell" title={item.path}>
                      {fileNote(item)}
                    </small>
                  </td>
                  <td>{displayDuration(item.durationMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {confirming && (
        <WindowDialog title="Add all" onClose={() => setConfirming(false)}>
          <p>
            Add all {displayCount(total)} matching items to{" "}
            <strong>{collectionName}</strong>? They are added here as a draft;
            nothing changes until you save.
          </p>
          <div className="dialog-actions">
            <button type="button" disabled={!canAddAll} onClick={addAllMatches}>
              Add {displayCount(total)} items
            </button>
            <button type="button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </WindowDialog>
      )}
      {filtering && (
        <CatalogFilterDialog
          applied={filter}
          roots={roots.data}
          onApply={(applied) => {
            setFiltering(false);
            setFilter(applied);
          }}
          onClose={() => setFiltering(false)}
        />
      )}
    </fieldset>
  );
}
