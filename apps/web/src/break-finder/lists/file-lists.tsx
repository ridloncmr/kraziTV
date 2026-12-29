import { useCallback, useState } from "react";
import { TabbedPanel } from "../../controls/tabbed-panel/tabbed-panel.js";
import type {
  BreakFileList,
  BreakScanStatus,
} from "../../http/contracts/break-scan.js";
import { LISTS_LABEL, tabLabel } from "../break-finder-words.js";
import { FileList } from "./file-list.js";
import type { FileListView } from "./use-break-file-page.js";

const TABS: readonly BreakFileList[] = [
  "checking",
  "up_next",
  "checked",
  "failed",
];
const WHOLE_LIST: FileListView = { search: "", filter: null, offset: 0 };

/**
 * Break Finder's four lists, one tab each. What a tab shows is kept while the
 * window is open, so a look at another tab loses no place in a long list.
 */
export function FileLists({
  status,
  isStatusFailing,
  visible,
  onChanged,
}: {
  status: BreakScanStatus;
  /** Whether the last read of the status failed, which the window already says. */
  isStatusFailing: boolean;
  /** False while the window is minimized or the page hidden, which stops polling. */
  visible: boolean;
  /** Reads the status again at once, after a file was asked for. */
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<BreakFileList>("checking");
  const [views, setViews] = useState<
    Partial<Record<BreakFileList, FileListView>>
  >({});
  /** Changes some of what the open tab shows, keeping the rest. */
  const changeView = useCallback(
    (change: Partial<FileListView>) =>
      setViews((current) => ({
        ...current,
        [tab]: { ...(current[tab] ?? WHOLE_LIST), ...change },
      })),
    [tab],
  );
  return (
    <TabbedPanel
      label={LISTS_LABEL}
      idPrefix="break-finder"
      tabs={TABS.map((key) => ({ key, label: tabLabel(key, status.counts) }))}
      selected={tab}
      onSelect={setTab}
    >
      <FileList
        key={tab}
        list={tab}
        status={status}
        isStatusFailing={isStatusFailing}
        view={views[tab] ?? WHOLE_LIST}
        visible={visible}
        onView={changeView}
        onChanged={onChanged}
      />
    </TabbedPanel>
  );
}
