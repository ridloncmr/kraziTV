import { useEffect, useId, useRef, useState } from "react";
import { SKIPPED_ON_AIR_WORDS } from "../../clip-types/skipped-on-air-words.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../controls/dialogs/window-dialog.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import { lastPageOffset } from "../../controls/pager/last-page-offset.js";
import { Pager } from "../../controls/pager/pager.js";
import { useRangeToggle } from "../../controls/selection/use-range-toggle.js";
import type {
  SuggestionAnswer,
  SuggestionPage,
} from "../../http/contracts/clip-type-suggestions.js";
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
import {
  answeredWords,
  declineWords,
  LIST_CHANGED_WORDS,
} from "./suggestion-words.js";

/** How many files the list shows at once. */
const PAGE_SIZE = 50;

/**
 * Lists the types kraziTV suggests, for the owner to accept or decline by
 * ticking. Nothing is sent that the owner did not see ticked: only groups on a
 * page they opened are, nothing starts ticked once they have answered, and a
 * list that changed clears every tick. It stays open after an answer, so what
 * was left can be answered next or wait. A failed answer keeps every tick.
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
  const [outcome, setOutcome] = useState("");
  // Kept until the next tick or answer, which is when it stops being true.
  const [ticksWereCleared, setTicksWereCleared] = useState(false);
  // The last page read stays on screen while another is read.
  const [page, setPage] = useState<SuggestionPage>();
  // Whether the page is the one an answer settled, not yet read again.
  const [isOutdated, setIsOutdated] = useState(false);
  const [ticks, setTicks] = useState<SuggestionTicks>(new Map());
  // Groups arrive ticked as the server says only until the first answer or
  // change, so none slips unread into the next answer.
  const [opensTicked, setOpensTicked] = useState(true);
  const count = tickedCount(ticks);
  if (list.data && list.data !== page) {
    const changed =
      page !== undefined && page.fingerprint !== list.data.fingerprint;
    setPage(list.data);
    setIsOutdated(false);
    setTicks(
      withPage(
        changed ? new Map() : ticks,
        list.data.groups,
        opensTicked && !changed,
      ),
    );
    if (changed) {
      setOpensTicked(false);
      if (count > 0) setTicksWereCleared(true);
    }
  }
  // The read after an answer would clear a tick made before it arrived. A
  // failed read unlocks the page, or the owner could do nothing but close.
  const locked =
    answer.pending || (isOutdated && (list.loading || !list.error));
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
  const changeTicks = (next: SuggestionTicks) => {
    setTicks(next);
    setTicksWereCleared(false);
  };
  const isOn = (id: string) => isTicked(ticks, keyOf.get(id) ?? "", id);
  const range = useRangeToggle([...keyOf.keys()], isOn, (ids, on) => {
    // The disabled fieldset stops the ticks, but not a click on a row.
    if (!locked) changeTicks(withFiles(ticks, groups, ids, on));
  });
  const shownCount = [...keyOf.keys()].filter(isOn).length;
  const declineNote = useId();

  /** Sends the ticked files, then shows what is left from its first page. */
  function send(kind: "accept" | "decline") {
    if (!page) return;
    setOutcome("");
    setTicksWereCleared(false);
    setOpensTicked(false);
    const body: SuggestionAnswer = {
      fingerprint: page.fingerprint,
      selections: tickedSelections(ticks),
    };
    // The clicked button is about to be disabled, which would drop focus out
    // of the dialog, and the outcome is told at the top.
    top.current?.focus();
    void answer.run<{ acceptedItemCount?: number; declinedItemCount?: number }>(
      `/media-items/clip-type-suggestions/${kind}`,
      "POST",
      body,
      ({ acceptedItemCount, declinedItemCount }) => {
        const words = answeredWords(
          kind,
          acceptedItemCount ?? declinedItemCount ?? 0,
          count,
        );
        setTicks(withNoTicks);
        setIsOutdated(true);
        setOutcome(words);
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
              : outcome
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
        <fieldset disabled={locked}>
          <legend>Suggested types</legend>
          <p>
            These files may not be episodes or movies. Leave ticked only the
            ones kraziTV has right and click Accept. Nothing is ticked after
            that, so tick any it has wrong and click Decline. Unticked files
            wait for next time.
          </p>
          <p className="secondary">
            Accepting a whole group by the box on its heading can set its
            folder&apos;s type too, so files added later follow.{" "}
            {SKIPPED_ON_AIR_WORDS}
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
                    onTickGroup={(on) => changeTicks(withGroup(ticks, key, on))}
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
        {/* Here, where the ticked count was: a page turn scrolls the top away.
            Always present, so a screen reader hears it fill. */}
        <div role="status" className="suggestion-note">
          {ticksWereCleared && (
            <p className="inline-notice">{LIST_CHANGED_WORDS}</p>
          )}
        </div>
        {page && page.total > 0 && (
          <>
            {count > 0 && (
              <span id={declineNote} className="secondary suggestion-note">
                {declineWords(count, count - shownCount)}
              </span>
            )}
            <button
              disabled={answer.pending || count === 0}
              onClick={() => send("accept")}
            >
              Accept {filesWords(count)}
            </button>
            <button
              disabled={answer.pending || count === 0}
              aria-describedby={count > 0 ? declineNote : undefined}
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
