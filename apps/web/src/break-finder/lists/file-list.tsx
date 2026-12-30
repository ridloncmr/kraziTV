import { useCallback, useEffect, useRef, useState } from "react";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import { Pager } from "../../controls/pager/pager.js";
import { useRowFocus } from "../../controls/selection/use-row-focus.js";
import { resourcePath } from "../../http/api-client.js";
import type {
  BreakFileList,
  BreakScanStatus,
  CheckedFilter,
  ListedBreakFile,
} from "../../http/contracts/break-scan.js";
import { useMutation } from "../../http/resources/use-resource.js";
import {
  askedWords,
  CHECKED_FILTERS,
  COLUMNS,
  emptyWords,
  FILTER_LABEL,
  listNotes,
  SEARCH_LABEL,
  SEARCH_PLACEHOLDER,
  staleRowWords,
} from "../break-finder-words.js";
import { BreaksDialog } from "../breaks-dialog/breaks-dialog.js";
import { FileRow, type FileAction } from "./file-row.js";
import {
  PAGE_SIZE,
  useBreakFilePage,
  type FileListView,
} from "./use-break-file-page.js";
import { useFileSteps } from "./use-file-steps.js";

/**
 * One of Break Finder's lists: its search, its filter when it is the checked
 * files, and a page of rows. The server decides what is in it and in what
 * order; a file asked for here therefore moves to another list by itself.
 */
export function FileList({
  list,
  status,
  isStatusFailing,
  view,
  visible,
  onView,
  onChanged,
}: {
  list: BreakFileList;
  status: BreakScanStatus;
  /** Whether the last read of the status failed, which the window already says. */
  isStatusFailing: boolean;
  view: FileListView;
  visible: boolean;
  /** Changes some of what is shown, keeping the rest; stable between renders. */
  onView: (change: Partial<FileListView>) => void;
  /** Reads the status again at once, after a file was asked for. */
  onChanged: () => void;
}) {
  const turnTo = useCallback((offset: number) => onView({ offset }), [onView]);
  const { shown, isCurrent, error, refresh } = useBreakFilePage(
    list,
    view,
    visible,
    turnTo,
  );
  const page = shown?.page;
  // The server's work goes on without this window, so closing it right after
  // a press must not take the press back.
  const change = useMutation({ outlivesClose: true });
  const [asked, setAsked] = useState<{
    id: string;
    title: string;
    message?: string;
  }>();
  const table = useRef<HTMLDivElement>(null);
  // A file asked for leaves the page it was on.
  const focus = useRowFocus();
  const steps = useFileSteps(list);
  const isPaused = status.state === "paused";
  const isNarrowed = view.filter !== null || view.search.trim() !== "";
  // A list can be a poll old, so a file that moved on meanwhile is no error.
  const stale = asked && staleRowWords(change.error, asked.title);

  // What was refused may be out of date, here and in the counts.
  useEffect(() => {
    if (change.error === undefined) return;
    refresh();
    onChanged();
  }, [change.error, refresh, onChanged]);

  /** Asks for one file's check, or moves it up, and reads everything again. */
  function ask({ mediaItem: { id, title } }: ListedBreakFile, how: FileAction) {
    if (change.pending) return;
    setAsked({ id, title });
    void change.run(
      `${resourcePath("media-items", id)}/breaks/${how === "next" ? "check-next" : "check"}`,
      "POST",
      undefined,
      () => {
        setAsked({ id, title, message: askedWords(title, how, isPaused) });
        refresh();
        onChanged();
      },
    );
  }

  return (
    <div ref={focus.list} tabIndex={-1} className="break-files">
      <div className="list-toolbar">
        <label className="search-field">
          {SEARCH_LABEL}
          <input
            type="search"
            value={view.search}
            placeholder={SEARCH_PLACEHOLDER}
            onChange={(event) =>
              onView({ search: event.target.value, offset: 0 })
            }
          />
        </label>
        {list === "checked" && (
          <label className="break-filter">
            {FILTER_LABEL}
            <select
              value={view.filter ?? ""}
              onChange={(event) =>
                onView({
                  filter: (event.target.value || null) as CheckedFilter | null,
                  offset: 0,
                })
              }
            >
              {CHECKED_FILTERS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {listNotes(list, status).map((line) => (
        <p key={line} className="secondary">
          {line}
        </p>
      ))}
      {/* In view from every row, since its button may be a whole page down. */}
      <div className="break-answer">
        <RequestFeedback
          loading={change.pending}
          error={
            stale
              ? undefined
              : (change.error ?? (isStatusFailing ? undefined : error))
          }
          message={change.pending ? undefined : (stale ?? asked?.message)}
        />
      </div>
      {page && page.total > 0 && (
        <>
          {/* The tab counts the whole list; this, what the search and filter keep. */}
          {isNarrowed && page.total <= PAGE_SIZE && (
            <p>{filesWords(page.total)}</p>
          )}
          <Pager
            offset={view.offset}
            limit={PAGE_SIZE}
            total={page.total}
            list={table}
            onChange={turnTo}
          />
        </>
      )}
      {/* The page before stays while the next loads, and its total says nothing
          about the search and filter now in use. */}
      {isCurrent && shown?.page.total === 0 && (
        <p className="empty-state">
          {emptyWords(list, shown.view.filter, shown.view.search !== "")}
        </p>
      )}
      {shown && shown.page.items.length > 0 && (
        <div ref={table} className="table-scroll" aria-busy={!isCurrent}>
          <table>
            <thead>
              <tr>
                {COLUMNS[list].map((column) => (
                  <th key={column}>{column}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.page.items.map((file, index) => (
                <FileRow
                  key={file.mediaItem.id}
                  ref={focus.row}
                  list={list}
                  file={file}
                  isPaused={isPaused}
                  isAsked={file.mediaItem.id === asked?.id}
                  onAsk={(how) => ask(file, how)}
                  onOpen={() => steps.open(shown, index)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {steps.file && (
        <BreaksDialog
          item={steps.file}
          visible={visible}
          steps={steps}
          onClose={steps.close}
        />
      )}
    </div>
  );
}
