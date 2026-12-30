import { useId, useRef, useState } from "react";
import {
  CatalogFilterDialog,
  keysInUse,
} from "../catalog-filter/catalog-filter-dialog.js";
import { CLIP_TYPE_LABELS } from "../clip-types/clip-type-label.js";
import { CollectionTypeSelect } from "../collection-types/collection-type-select.js";
import {
  type CollectionType,
  collectionTypeLabel,
  collectionTypeOf,
  hasCollectionType,
} from "../collection-types/collection-type.js";
import { MixedCheckbox } from "../controls/mixed-checkbox/mixed-checkbox.js";
import { Pager } from "../controls/pager/pager.js";
import { holdEnter } from "../controls/search-field/hold-enter.js";
import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import type { ProgramId } from "../desktop/contracts.js";
import type { MediaCollectionSummary } from "../http/contracts/collections.js";
import type {
  ClipType,
  MediaFilter,
  MediaRoot,
} from "../http/contracts/media.js";
import type { AssignmentMember } from "../http/contracts/programming.js";
import { useResource } from "../http/resources/use-resource.js";
import {
  FolderPicker,
  type PickedFolder,
} from "../media-folders/folder-picker.js";
import { fileNote } from "../media-availability/availability-label.js";
import {
  NO_COLLECTIONS_YET,
  NO_MEDIA_YET,
  noCollectionsWords,
  noItemsWords,
} from "./empty-results.js";
import { useMediaItemPage } from "./use-media-item-page.js";

const ITEM_LIMIT = 25;

/** One search result: a collection or a single item, with the name it shows. */
export interface FoundMember {
  member: AssignmentMember;
  name: string;
  /** What tells the result apart from others of the same name. */
  detail: string;
  /** A single item's full path, shown as a tooltip under its file name; a collection has none. */
  path?: string;
}

/**
 * Searches media collections or single media items, as the owner toggles,
 * with a checkbox per result; checks survive the toggle because the caller
 * holds them. Collections are matched by name, and optionally narrowed to
 * one collection type, from the list the caller already holds. Items come
 * one server page at a time, narrowed by the same **Filter** dialog the
 * Media Library uses, so the results never hold the whole catalog.
 * `unavailable` results show why they cannot be checked; `hidden` results
 * are left out entirely, for a caller where they would be clutter, so a
 * page of items may show fewer than its limit. Given a `clipType`, it starts
 * narrowed to that type, items of it and collections holding one, behind a
 * checkbox the owner can clear. When nothing exists to pick yet, the empty
 * result opens Media Library. Only a caller that gives `onPickFolder` is
 * offered **Folders** too: a folder is no result to check, since the caller
 * makes a collection of it first.
 */
export function CollectionOrItemSearch({
  collections,
  checked,
  unavailable = new Map(),
  hidden = new Set(),
  clipType,
  visible,
  onToggle,
  onPickFolder,
  openProgram,
}: {
  collections: readonly MediaCollectionSummary[] | undefined;
  /** Results shown checked, by member key. */
  checked: ReadonlySet<string>;
  /** Results that cannot be checked, by member key, with the reason. */
  unavailable?: ReadonlyMap<string, string>;
  /** Results left out of the list, by member key. */
  hidden?: ReadonlySet<string>;
  /** The type it starts narrowed to; without one it starts on everything and has no checkbox. */
  clipType?: ClipType;
  visible: boolean;
  onToggle: (found: FoundMember, checked: boolean) => void;
  /** Takes a folder the owner wants a collection of; without it no folders are offered. */
  onPickFolder?: (folder: PickedFolder) => void;
  /** Opens another program, such as Media Library when there is nothing to pick. */
  openProgram: (id: ProgramId) => void;
}) {
  const kindName = useId();
  const [kind, setKind] = useState<"collections" | "items" | "folders">(
    "collections",
  );
  const [search, setSearch] = useState("");
  // Narrows the collections to one collection type; null shows every type.
  const [type, setType] = useState<CollectionType | null>(null);
  const [filter, setFilter] = useState<MediaFilter>(
    clipType ? { clipType: [clipType] } : {},
  );
  const [filtering, setFiltering] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  const items = useMediaItemPage(
    search,
    ITEM_LIMIT,
    visible && kind === "items",
    { filter },
  );
  // Only the filter dialog lists media roots, so they are read while it is open.
  const roots = useResource<MediaRoot[]>(
    filtering ? "/media-roots" : null,
    visible,
  );
  const filtersInUse = keysInUse(filter);
  // The one type both views are narrowed to. Read from the filter, so the
  // checkbox and Type in the Filter dialog can never disagree.
  const onlyType =
    clipType && filter.clipType?.join() === clipType ? clipType : undefined;
  const words = search.trim().toLowerCase();
  const offered = collections?.filter(
    (collection) => !onlyType || collection.clipTypes.includes(onlyType),
  );
  const matched: FoundMember[] =
    kind === "collections"
      ? (offered ?? [])
          .filter(
            (collection) =>
              hasCollectionType(collection, type) &&
              collection.name.toLowerCase().includes(words),
          )
          .map((collection) => ({
            member: {
              kind: "collection" as const,
              mediaCollectionId: collection.id,
            },
            name: collection.name,
            // Its type tells apart collections whose names read alike.
            detail: collectionTypeLabel(collectionTypeOf(collection)),
          }))
      : (items.data?.items ?? []).map((item) => ({
          member: { kind: "media_item" as const, mediaItemId: item.id },
          name: item.title,
          detail: fileNote(item),
          path: item.path,
        }));
  const found = matched.filter(
    (result) => !hidden.has(memberKey(result.member)),
  );
  const empty =
    matched.length > 0 && found.length === 0
      ? kind === "collections"
        ? "Every matching collection is already added."
        : "Everything on this page is already added."
      : kind === "collections"
        ? collections && found.length === 0
          ? noCollectionsWords({
              total: collections.length,
              isSearched: words !== "" || type !== null,
              onlyType,
            })
          : undefined
        : // The page before stays while the next loads, and its total says
          // nothing about the filter now in use.
          items.current && items.data?.total === 0
          ? noItemsWords({
              isSearched: items.search !== "",
              filtersInUse,
              onlyType,
            })
          : undefined;
  const nothingYet = empty === NO_COLLECTIONS_YET || empty === NO_MEDIA_YET;
  const kinds = (
    <fieldset className="inline-form">
      <legend>Search</legend>
      <label className="choice">
        <input
          type="radio"
          name={kindName}
          checked={kind === "collections"}
          onChange={() => setKind("collections")}
        />
        Collections
      </label>
      <label className="choice">
        <input
          type="radio"
          name={kindName}
          checked={kind === "items"}
          onChange={() => setKind("items")}
        />
        Single items
      </label>
      {onPickFolder && (
        <label className="choice">
          <input
            type="radio"
            name={kindName}
            checked={kind === "folders"}
            onChange={() => setKind("folders")}
          />
          Folders
        </label>
      )}
    </fieldset>
  );
  if (onPickFolder && kind === "folders") {
    return (
      <div>
        {kinds}
        <FolderPicker
          visible={visible}
          onPick={onPickFolder}
          openProgram={openProgram}
        />
      </div>
    );
  }
  return (
    <div>
      {kinds}
      <div className="inline-form">
        <label>
          {kind === "collections" ? "Find collections" : "Find media"}
          <input
            type="search"
            value={search}
            placeholder={
              kind === "collections" ? "Collection name" : "Title or path"
            }
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={holdEnter}
          />
        </label>
        {kind === "collections" && offered && (
          <CollectionTypeSelect
            collections={offered.filter(
              (collection) =>
                !hidden.has(
                  memberKey({
                    kind: "collection",
                    mediaCollectionId: collection.id,
                  }),
                ),
            )}
            value={type}
            onChange={setType}
          />
        )}
      </div>
      {clipType && (
        <label className="choice">
          <input
            type="checkbox"
            checked={onlyType !== undefined}
            onChange={(event) => {
              const { clipType: _, ...rest } = filter;
              setFilter(
                event.target.checked ? { ...rest, clipType: [clipType] } : rest,
              );
            }}
          />
          {kind === "collections"
            ? `Only collections with a file marked ${CLIP_TYPE_LABELS[clipType]}`
            : `Only files marked ${CLIP_TYPE_LABELS[clipType]}`}
        </label>
      )}
      {kind === "items" && (
        <div className="list-toolbar">
          <button type="button" onClick={() => setFiltering(true)}>
            {filtersInUse > 0 ? `Filter (${filtersInUse})…` : "Filter…"}
          </button>
          {items.data && (
            <Pager
              offset={items.offset}
              limit={ITEM_LIMIT}
              total={items.data.total}
              list={list}
              onChange={items.setOffset}
            />
          )}
        </div>
      )}
      {found.length > 0 && (
        <SelectAllHeader
          label={kind === "items" ? "Select all on this page" : "Select all"}
          selectable={found.filter(
            (result) => !unavailable.has(memberKey(result.member)),
          )}
          checked={checked}
          onToggle={onToggle}
        />
      )}
      <ul
        ref={list}
        aria-label="Search results"
        aria-busy={kind === "items" && items.loading}
        className="checkbox-list"
      >
        {found.map((result) => {
          const key = memberKey(result.member);
          const reason = unavailable.get(key);
          return (
            <li key={key}>
              <label className="choice">
                <input
                  type="checkbox"
                  checked={checked.has(key)}
                  disabled={reason !== undefined}
                  onChange={(event) => onToggle(result, event.target.checked)}
                />
                {result.name}{" "}
                <small className="secondary" title={result.path}>
                  {result.detail}
                  {reason ? ` · ${reason}` : ""}
                </small>
              </label>
            </li>
          );
        })}
      </ul>
      {empty && (
        <p className="secondary">
          {empty}
          {nothingYet && (
            <>
              {" "}
              <button type="button" onClick={() => openProgram("media")}>
                Open Media Library
              </button>
            </>
          )}
        </p>
      )}
      {kind === "items" && (
        <RequestFeedback loading={items.loading} error={items.error} />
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
    </div>
  );
}

/**
 * The results' header: one checkbox that checks every shown result that can
 * be checked, or unchecks them all once they are. It shows mixed while only
 * some are checked, and toggles each changed result through `onToggle`, so
 * the caller's per-result rules still apply.
 */
function SelectAllHeader({
  label,
  selectable,
  checked,
  onToggle,
}: {
  label: string;
  selectable: readonly FoundMember[];
  checked: ReadonlySet<string>;
  onToggle: (found: FoundMember, checked: boolean) => void;
}) {
  const count = selectable.filter((result) =>
    checked.has(memberKey(result.member)),
  ).length;
  const all = count > 0 && count === selectable.length;
  return (
    <div className="checkbox-list-header">
      <label className="choice">
        <MixedCheckbox
          count={count}
          total={selectable.length}
          disabled={selectable.length === 0}
          onChange={() => {
            for (const result of selectable) {
              if (checked.has(memberKey(result.member)) === all) {
                onToggle(result, !all);
              }
            }
          }}
        />
        {label}
      </label>
    </div>
  );
}

/** Identifies a member by kind and ID, so a result matches its saved member. */
export function memberKey(member: AssignmentMember): string {
  return member.kind === "collection"
    ? `collection:${member.mediaCollectionId}`
    : `media_item:${member.mediaItemId}`;
}
