import { useEffect, useState } from "react";
import { lastPageOffset } from "../../controls/pager/last-page-offset.js";
import { useSettledSearch } from "../../controls/search-field/use-settled-search.js";
import type {
  BreakFileList,
  BreakFilePage,
  CheckedFilter,
} from "../../http/contracts/break-scan.js";
import { useResource } from "../../http/resources/use-resource.js";

/** How many files a list shows at once. */
export const PAGE_SIZE = 50;

/** What one tab shows of its list. */
export interface FileListView {
  search: string;
  /** Null for every checked file; the other lists have no filter. */
  filter: CheckedFilter | null;
  offset: number;
}

/** A page of a list, with what it was asked for by. */
export interface ReadPage {
  page: BreakFilePage;
  view: FileListView;
}

/** The path of up to `limit` files of a list, from the view's offset on. */
export function filesPath(
  list: BreakFileList,
  { search, filter, offset }: FileListView,
  limit: number,
): string {
  const params = new URLSearchParams({
    list,
    ...(filter !== null && { filter }),
    q: search.trim(),
    limit: String(limit),
    offset: String(offset),
  });
  return `/break-scan/files?${params}`;
}

/**
 * Reads the shown page of one list every second while visible. The last page
 * stays on screen while another is read, so the list never empties under the
 * owner. A list that shrank below the shown page answers with no rows, which
 * `onOffset` then takes back to its last page.
 */
export function useBreakFilePage(
  list: BreakFileList,
  view: FileListView,
  visible: boolean,
  onOffset: (offset: number) => void,
) {
  const { offset } = view;
  const search = useSettledSearch(view.search);
  const wanted = { ...view, search };
  const read = useResource<BreakFilePage>(
    filesPath(list, wanted, PAGE_SIZE),
    visible,
    1_000,
  );
  const [last, setLast] = useState<ReadPage>();
  if (read.data && read.data !== last?.page)
    setLast({ page: read.data, view: wanted });
  const total = read.data?.total;
  useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total)
      onOffset(lastPageOffset(total, PAGE_SIZE));
  }, [total, offset, onOffset]);
  return {
    shown: read.data ? { page: read.data, view: wanted } : last,
    /** Whether `shown` is the one asked for, not the one it replaces. */
    isCurrent: read.data !== undefined,
    error: read.error,
    refresh: read.refresh,
  };
}
