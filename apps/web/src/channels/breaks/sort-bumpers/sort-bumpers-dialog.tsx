import { useEffect, useId, useRef, useState } from "react";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../../controls/dialogs/window-dialog.js";
import { lastPageOffset } from "../../../controls/pager/last-page-offset.js";
import { Pager } from "../../../controls/pager/pager.js";
import { withIds } from "../../../controls/selection/id-selection.js";
import type {
  BumperDirection,
  BumperDirectionWrite,
  BumperPage,
} from "../../../http/contracts/channel-buckets.js";
import {
  useMutation,
  useResource,
} from "../../../http/resources/use-resource.js";
import {
  BUMPER_DIRECTIONS,
  bumperDirectionWords,
  bumperSaveError,
  bumpersSetWords,
  CHECK_THE_LIST,
  NO_BUMPERS,
  setTickedWords,
  SORT_BUMPERS_INTRO,
  TICKED_FILES_LEFT,
  TICKS_COVER_ONE_PAGE,
} from "../breaks-words.js";
import { BumperTable } from "./bumper-table.js";

/** How many files the list shows at once. */
const PAGE_SIZE = 50;

/**
 * Lists what the Bumpers bucket can air, for the owner to say which way each
 * file faces, one at a time or every ticked one at once. Each choice is saved
 * as it is made. Only ticked files on the page in view are ever sent, so
 * nothing changes that the owner cannot see ticked. A failed save keeps the
 * dialog and the ticks and reads the list again, since an answer that never
 * came leaves unknown what is stored.
 */
export function SortBumpersDialog({
  path,
  onClose,
}: {
  /** The Bumpers bucket's own path. */
  path: string;
  onClose: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const list = useResource<BumperPage>(
    `${path}/clips?limit=${PAGE_SIZE}&offset=${offset}`,
  );
  const change = useMutation();
  // The last page read stays on screen while another is read.
  const [page, setPage] = useState<BumperPage>();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  // What was last saved, shown until the list is read again with it.
  const [sent, setSent] = useState<BumperDirectionWrite>();
  const [outcome, setOutcome] = useState("");
  if (list.data && list.data !== page) {
    setPage(list.data);
    if (!change.pending) setSent(undefined);
  }
  // A bucket that shrank elsewhere can leave the offset past the end.
  const total = list.data?.total;
  useEffect(() => {
    if (total !== undefined && offset > 0 && offset >= total)
      setOffset(lastPageOffset(total, PAGE_SIZE));
  }, [total, offset]);

  // Saving switches every control off, which would drop the focus out of the
  // dialog. It waits in the footer, then goes back to the field it came from
  // unless the owner has moved it since.
  const footer = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement>(null);
  useEffect(() => {
    if (change.pending) return;
    if (document.activeElement === footer.current) returnTo.current?.focus();
    returnTo.current = null;
  }, [change.pending]);

  const table = useRef<HTMLDivElement>(null);
  const setLabel = useId();
  const bumpers = (page?.items ?? []).map((item) =>
    sent?.mediaItemIds.includes(item.id)
      ? { ...item, bumperDirection: sent.bumperDirection }
      : item,
  );
  const tickedIds = bumpers.map(({ id }) => id).filter((id) => ticked.has(id));
  // Rows of a page being replaced can be read, but not acted on.
  const locked = change.pending || list.data === undefined;

  /** Saves one direction for the files, then reads the list again whatever came of it. */
  async function save(
    mediaItemIds: string[],
    bumperDirection: BumperDirection,
    onSaved?: () => void,
  ) {
    const body: BumperDirectionWrite = { mediaItemIds, bumperDirection };
    setOutcome("");
    setSent(body);
    footer.current?.focus({ preventScroll: true });
    const error = await change.run(
      "/media-items/bumper-directions/batch",
      "POST",
      body,
      onSaved,
    );
    if (error) setSent(undefined);
    list.refresh();
  }

  return (
    <WindowDialog title="Sort bumpers" busy={change.pending} onClose={onClose}>
      <p>{SORT_BUMPERS_INTRO}</p>
      {page && page.total > PAGE_SIZE && (
        <p className="secondary">{TICKS_COVER_ONE_PAGE}</p>
      )}
      {page?.total === 0 && <p className="empty-state">{NO_BUMPERS}</p>}
      {page && (
        <Pager
          offset={offset}
          limit={PAGE_SIZE}
          total={page.total}
          list={table}
          // A save that fails needs its ticks, which turning the page clears.
          // Not `locked`: after a page could not be read, this is the way back.
          disabled={change.pending}
          onChange={(next) => {
            setTicked(new Set());
            setOffset(next);
          }}
        />
      )}
      {bumpers.length > 0 && (
        <BumperTable
          bumpers={bumpers}
          tickedIds={tickedIds}
          locked={locked}
          list={table}
          // Built from the ticks in view, so files that left are forgotten.
          onTick={(ids, on) => setTicked(withIds(new Set(tickedIds), ids, on))}
          onDirection={(id, direction, field) => {
            returnTo.current = field;
            void save([id], direction);
          }}
        />
      )}
      <div className="dialog-actions">
        <div ref={footer} tabIndex={-1} className="dialog-note">
          <RequestFeedback
            loading={list.loading || change.pending}
            error={bumperSaveError(change.error) ?? list.error}
            message={change.error ? CHECK_THE_LIST : outcome}
          />
          <div role="status">
            {ticked.size > tickedIds.length && (
              <p className="inline-notice">{TICKED_FILES_LEFT}</p>
            )}
          </div>
        </div>
        {bumpers.length > 0 && (
          <div role="group" aria-labelledby={setLabel} className="row-actions">
            <span id={setLabel}>{setTickedWords(tickedIds.length)}</span>
            {BUMPER_DIRECTIONS.map((direction) => (
              <button
                key={direction}
                type="button"
                disabled={locked || tickedIds.length === 0}
                onClick={() =>
                  void save(tickedIds, direction, () => {
                    setTicked(new Set());
                    setOutcome(bumpersSetWords(tickedIds.length, direction));
                  })
                }
              >
                {bumperDirectionWords(direction)}
              </button>
            ))}
          </div>
        )}
        <button type="button" disabled={change.pending} onClick={onClose}>
          Close
        </button>
      </div>
    </WindowDialog>
  );
}
