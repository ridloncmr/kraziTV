import { useEffect, useRef, useState } from "react";
import { SKIPPED_ON_AIR_WORDS } from "../../clip-types/skipped-on-air-words.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import { lastPageOffset } from "../../controls/pager/last-page-offset.js";
import { Pager } from "../../controls/pager/pager.js";
import { useRangeToggle } from "../../controls/selection/use-range-toggle.js";
import type { SuggestionPage } from "../../http/contracts/clip-type-suggestions.js";
import { useMutation, useResource } from "../../http/resources/use-resource.js";
import { SuggestionGroupRows } from "./suggestion-group-rows.js";
import {
  groupKey,
  groupTickedCount,
  isTicked,
  tickedCount,
  tickedSelections,
  withFiles,
  withGroup,
  withNoTicks,
  withPage,
  type SuggestionTicks,
} from "./suggestion-ticks.js";
import { answeredWords } from "./suggestion-words.js";

/** How many files the list shows at once. */
const PAGE_SIZE = 50;

/**
 * Lists the types kraziTV suggests, for the owner to accept or decline by
 * ticking. It stays open after an answer, with nothing ticked in the groups
 * already seen, so what was left can be answered next or wait. Only groups on
 * a page the owner opened are ever sent. A failed answer keeps every tick.
 */
export function ReviewSuggestionsDialog({
  onAnswered,
  onClose,
}: {
  /** Called with the feedback line once the server committed an answer. */
  onAnswered: (feedback: string) => void;
  onClose: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const list = useResource<SuggestionPage>(
    `/media-items/clip-type-suggestions?limit=${PAGE_SIZE}&offset=${offset}`,
  );
  const answer = useMutation();
  const [notice, setNotice] = useState("");
  // The last page read stays on screen while another is read.
  const [page, setPage] = useState<SuggestionPage>();
  const [ticks, setTicks] = useState<SuggestionTicks>(new Map());
  if (list.data && list.data !== page) {
    setPage(list.data);
    setTicks(withPage(ticks, list.data.groups));
  }
  const top = useRef<HTMLDivElement>(null);
  const table = useRef<HTMLDivElement>(null);
  // Files answered or scanned elsewhere can leave the offset past the end.
  const total = list.data?.total;
  useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total)
      setOffset(lastPageOffset(total, PAGE_SIZE));
  }, [total, offset]);

  const groups = page?.groups ?? [];
  const keyOf = new Map(
    groups.flatMap((group) =>
      group.files.map((file) => [file.mediaItemId, groupKey(group)]),
    ),
  );
  const isOn = (id: string) => isTicked(ticks, keyOf.get(id) ?? "", id);
  const range = useRangeToggle([...keyOf.keys()], isOn, (ids, on) => {
    // The disabled fieldset stops the ticks, but not a click on a row.
    if (!answer.pending) setTicks(withFiles(ticks, groups, ids, on));
  });
  const count = tickedCount(ticks);

  /** Sends the ticked files, then shows what is left from its first page. */
  function send(kind: "accept" | "decline") {
    setNotice("");
    // The clicked button is about to be disabled, which would drop focus out
    // of the dialog, and the outcome is told at the top.
    top.current?.focus();
    void answer.run<{ acceptedItemCount?: number; declinedItemCount?: number }>(
      `/media-items/clip-type-suggestions/${kind}`,
      "POST",
      { selections: tickedSelections(ticks) },
      ({ acceptedItemCount, declinedItemCount }) => {
        const words = answeredWords(
          kind,
          acceptedItemCount ?? declinedItemCount ?? 0,
        );
        setTicks(withNoTicks);
        setNotice(words);
        setOffset(0);
        list.refresh();
        onAnswered(words);
      },
    );
  }

  return (
    <WindowDialog
      title="Review suggestions"
      busy={answer.pending}
      onClose={onClose}
    >
      <div ref={top} tabIndex={-1}>
        <RequestFeedback
          loading={list.loading || answer.pending}
          error={answer.error ?? list.error}
          message={
            answer.pending
              ? "Saving your answer. This can take a few seconds when there are many files."
              : notice
          }
        />
      </div>
      {page?.total === 0 && (
        <p className="empty-state">
          No suggestions are waiting. To set a type yourself, select files in
          Media Library and click Type….
        </p>
      )}
      {page && page.total > 0 && (
        <fieldset disabled={answer.pending}>
          <legend>Suggested types</legend>
          <p>
            These files may not be episodes or movies. Tick the ones kraziTV has
            right and click Accept, or tick the ones it has wrong and click
            Decline. Unticked files wait for next time.
          </p>
          <p className="secondary">
            Accepting everything in a folder named for a type can set the folder
            too, so files added to it later follow. {SKIPPED_ON_AIR_WORDS}
          </p>
          {page.total > PAGE_SIZE && (
            <p className="secondary">
              Ticking a group covers its files on every page. Groups on pages
              you have not opened are left alone.
            </p>
          )}
          <div
            ref={table}
            className="table-scroll"
            aria-busy={list.loading || answer.pending}
          >
            <table>
              <thead>
                <tr>
                  <th className="narrow-column">Select</th>
                  <th>Title / file</th>
                  <th className="narrow-column">Duration</th>
                </tr>
              </thead>
              {groups.map((group) => {
                const key = groupKey(group);
                return (
                  <SuggestionGroupRows
                    key={key}
                    group={group}
                    tickedCount={groupTickedCount(ticks, key)}
                    isTicked={isOn}
                    range={range}
                    onTickGroup={(on) => setTicks(withGroup(ticks, key, on))}
                  />
                );
              })}
            </table>
          </div>
          <Pager
            offset={offset}
            limit={PAGE_SIZE}
            total={page.total}
            list={table}
            onChange={setOffset}
          />
        </fieldset>
      )}
      <div className="dialog-actions">
        {page && page.total > 0 && (
          <>
            <button
              disabled={answer.pending || count === 0}
              onClick={() => send("accept")}
            >
              Accept {filesWords(count)}
            </button>
            <button
              disabled={answer.pending || count === 0}
              onClick={() => send("decline")}
            >
              Decline {filesWords(count)}
            </button>
          </>
        )}
        <button disabled={answer.pending} onClick={onClose}>
          Close
        </button>
      </div>
    </WindowDialog>
  );
}
