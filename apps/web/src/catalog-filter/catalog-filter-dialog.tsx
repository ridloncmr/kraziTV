import { useState } from "react";
import {
  optionValue,
  type CatalogOption,
} from "../catalog-options/catalog-option.js";
import { CLIP_TYPE_LABELS } from "../clip-types/clip-type-label.js";
import type {
  CatalogDecade,
  MediaFilter,
  MediaFilterKey,
  MediaRoot,
} from "../http/contracts/media.js";
import { WindowDialog } from "../controls/dialogs/window-dialog.js";
import { AVAILABILITY_LABELS } from "../media-availability/availability-label.js";
import { useResource } from "../http/resources/use-resource.js";
import { FilterSection, type FilterOption } from "./filter-section.js";

/** Every value of a words table as a filter option, in the table's order. */
function labeledOptions(labels: Record<string, string>): FilterOption[] {
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}

/** Sections whose values never change. */
const FIXED_SECTIONS: {
  key: MediaFilterKey;
  legend: string;
  options: FilterOption[];
}[] = [
  {
    key: "matchState",
    legend: "Match",
    options: [
      { value: "matched", label: "Matched" },
      { value: "ambiguous", label: "Needs your choice" },
      { value: "unmatched", label: "Unmatched" },
      { value: "lookup_failed", label: "Lookup failed" },
      { value: "rejected", label: "Rejected" },
      { value: "not_looked_up", label: "Not looked up" },
      { value: "file_changed", label: "File changed" },
      { value: "episode_unlisted", label: "Episode not listed on TMDB" },
    ],
  },
  {
    key: "contentType",
    legend: "Content",
    options: [
      { value: "movie", label: "Movie" },
      { value: "episode", label: "TV episode" },
      { value: "extra", label: "Extra" },
      { value: "unidentified", label: "Unidentified" },
    ],
  },
  {
    key: "clipType",
    legend: "Type",
    options: labeledOptions(CLIP_TYPE_LABELS),
  },
  {
    key: "status",
    legend: "Availability",
    options: labeledOptions(AVAILABILITY_LABELS),
  },
  {
    key: "detail",
    legend: "Details",
    options: [
      { value: "corrected", label: "Corrected by you" },
      { value: "tmdb_expired", label: "TMDB data expired" },
      { value: "refresh_failed", label: "TMDB refresh failed" },
      { value: "needs_rescan", label: "Needs rescan" },
      { value: "hinted", label: "Playback hints by you" },
    ],
  },
  {
    key: "collection",
    legend: "Collections",
    options: [{ value: "none", label: "In no collection" }],
  },
  {
    key: "pictureSize",
    legend: "Picture size",
    options: [
      { value: "4k", label: "4K" },
      { value: "1080p", label: "1080p" },
      { value: "720p", label: "720p" },
      { value: "sd", label: "SD" },
    ],
  },
  {
    key: "shape",
    legend: "Shape",
    options: [
      { value: "widescreen", label: "Widescreen" },
      { value: "4:3", label: "4:3" },
    ],
  },
  {
    key: "fieldOrder",
    legend: "Interlacing",
    options: [
      { value: "interlaced", label: "Interlaced" },
      { value: "progressive", label: "Progressive" },
    ],
  },
  {
    key: "breaks",
    legend: "Breaks",
    options: [
      { value: "has_breaks", label: "Has breaks" },
      { value: "none_found", label: "None found" },
      { value: "uses_chapter_marks", label: "Uses chapter marks" },
      { value: "not_checked", label: "Not checked" },
    ],
  },
];

/**
 * Sections listing what the catalog holds. All but the decades are read from
 * the same lists a collection criterion is chosen from, so a filter and a
 * criterion name the same items.
 */
const CATALOG_SECTIONS: {
  key: MediaFilterKey;
  legend: string;
  path: string;
  empty: string;
}[] = [
  {
    key: "decade",
    legend: "Decade",
    path: "/media-items/decades",
    empty: "No release dates are known yet.",
  },
  {
    key: "seriesTmdbId",
    legend: "TV series",
    path: "/media-collections/series",
    empty: "No TV series are matched yet.",
  },
  {
    key: "franchiseTmdbId",
    legend: "Franchise",
    path: "/media-collections/franchises",
    empty: "No movie franchises are matched yet.",
  },
  {
    key: "genre",
    legend: "Genre",
    path: "/media-collections/genres",
    empty: "No genres are known yet.",
  },
  {
    key: "tagId",
    legend: "Tag",
    path: "/media-collections/tags",
    empty: "No media is tagged yet.",
  },
];

/**
 * The dialog's panels in reading order, three to a row: what an item is and how
 * the catalog treats it, then its details, picture, and breaks, then its age
 * and what it was matched to, then its genre, media root, and tags. A panel is
 * one section or a stack of two short ones.
 */
const PANELS: MediaFilterKey[][] = [
  ["matchState"],
  ["clipType"],
  ["contentType", "status"],
  ["detail", "collection"],
  ["pictureSize", "breaks"],
  ["shape", "fieldOrder"],
  ["decade"],
  ["seriesTmdbId"],
  ["franchiseTmdbId"],
  ["genre"],
  ["mediaRootId"],
  ["tagId"],
];

/** Counts the filter keys in use, which the Filter button shows. */
export function keysInUse(filter: MediaFilter): number {
  return Object.values(filter).filter((values) => values.length > 0).length;
}

/**
 * The **Filter** dialog for any list of cataloged media items. Checking values changes only
 * a draft, which starts from the applied filter each time the dialog opens:
 * **Apply** hands the draft over, **Clear** hands over no filter, and
 * closing any other way discards the draft.
 */
export function CatalogFilterDialog({
  applied,
  roots,
  onApply,
  onClose,
}: {
  applied: MediaFilter;
  /** Undefined while the caller is still reading them. */
  roots: readonly MediaRoot[] | undefined;
  onApply: (filter: MediaFilter) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<MediaFilter>(applied);
  /** Checks or unchecks one value of one key, dropping a key left empty. */
  function toggle(key: MediaFilterKey, value: string, on: boolean) {
    setDraft((current) => {
      const rest = (current[key] ?? []).filter((kept) => kept !== value);
      const values = on ? [...rest, value] : rest;
      const next = { ...current };
      if (values.length > 0) next[key] = values;
      else delete next[key];
      return next;
    });
  }
  /** One section's props for `key`, wired to the draft. */
  function section(key: MediaFilterKey) {
    return {
      chosen: draft[key] ?? [],
      onToggle: (value: string, on: boolean) => toggle(key, value, on),
    };
  }
  /** The section that filters on `key`, whichever list its values come from. */
  function filterSection(key: MediaFilterKey) {
    const fixed = FIXED_SECTIONS.find((entry) => entry.key === key);
    if (fixed) {
      return (
        <FilterSection
          key={key}
          legend={fixed.legend}
          options={fixed.options}
          empty=""
          {...section(key)}
        />
      );
    }
    const listed = CATALOG_SECTIONS.find((entry) => entry.key === key);
    if (listed) {
      return (
        <CatalogFilterSection
          key={key}
          legend={listed.legend}
          path={listed.path}
          empty={listed.empty}
          {...section(key)}
        />
      );
    }
    return (
      <FilterSection
        key={key}
        legend="Media root"
        options={(roots ?? []).map((root) => ({
          value: root.id,
          label: root.path,
        }))}
        empty={roots ? "No media roots yet." : "Loading…"}
        {...section(key)}
      />
    );
  }
  return (
    <WindowDialog title="Filter media" onClose={onClose}>
      <div className="filter-sections">
        {PANELS.map((keys) => (
          <div key={keys.join()} className="filter-panel">
            {keys.map(filterSection)}
          </div>
        ))}
      </div>
      <div className="dialog-actions">
        <button type="button" onClick={() => onApply({})}>
          Clear
        </button>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" onClick={() => onApply(draft)}>
          Apply
        </button>
      </div>
    </WindowDialog>
  );
}

/**
 * One server-listed row as a filter offers it. A decade is only a year, so
 * this gives it the words the owner reads; every other row has a name.
 */
function toFilterOption(row: CatalogOption | CatalogDecade): FilterOption {
  const { itemCount } = row;
  return "decade" in row
    ? { value: String(row.decade), label: `${row.decade}s`, itemCount }
    : { value: optionValue(row), label: row.name, itemCount };
}

/**
 * A section whose values the server lists. While the list loads or fails
 * the section says so instead of showing an empty list.
 */
function CatalogFilterSection({
  legend,
  path,
  empty,
  chosen,
  onToggle,
}: {
  legend: string;
  path: string;
  empty: string;
  chosen: readonly string[];
  onToggle: (value: string, on: boolean) => void;
}) {
  const rows = useResource<(CatalogOption | CatalogDecade)[]>(path);
  const options = (rows.data ?? []).map(toFilterOption);
  return (
    <FilterSection
      legend={legend}
      options={options}
      chosen={chosen}
      onToggle={onToggle}
      empty={
        rows.error ? (
          // The request's text is for the tooltip; the owner reads one sentence.
          <span title={rows.error.message}>
            These could not be loaded. Close the filter and open it again.
          </span>
        ) : rows.data ? (
          empty
        ) : (
          "Loading…"
        )
      }
    />
  );
}
