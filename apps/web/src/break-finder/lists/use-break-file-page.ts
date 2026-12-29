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

/**
 * Reads the shown page of one list every second while visible. The last page
 * stays on screen while another is read, so the list never empties under the
 * owner. A list that shrank below the shown page answers with no rows, which
 * `onOffset` then takes back to its last page.
 */
export function useBreakFilePage(
  list: BreakFileList,
  { search, filter, offset }: FileListView,
  visible: boolean,
  onOffset: (offset: number) => void,
) {
  const q = useSettledSearch(search);
  const params = new URLSearchParams({
    list,
    ...(filter !== null && { filter }),
    q,
    limit: String(PAGE_SIZE),
    offset: String(offset),
  });
  const read = useResource<BreakFilePage>(
    `/break-scan/files?${params}`,
    visible,
    1_000,
  );
  const [shown, setShown] = useState<BreakFilePage>();
  if (read.data && read.data !== shown) setShown(read.data);
  const total = read.data?.total;
  useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total)
      onOffset(lastPageOffset(total, PAGE_SIZE));
  }, [total, offset, onOffset]);
  return {
    page: read.data ?? shown,
    /** Whether `page` is the one asked for, not the one it replaces. */
    isCurrent: read.data !== undefined,
    error: read.error,
    refresh: read.refresh,
  };
}
