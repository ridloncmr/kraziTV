import { type ReactNode, useState } from "react";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import type { TimeWindow } from "../../../controls/time-window/time-window.js";
import { useRowFocus } from "../../../controls/selection/use-row-focus.js";
import type { ProgramId } from "../../../desktop/contracts.js";
import type {
  ChannelBucket,
  ListedBucketMember,
} from "../../../http/contracts/channel-buckets.js";
import { memberKey } from "../../../media-search/collection-or-item-search.js";
import { AddToBucketDialog } from "../adding/add-to-bucket-dialog.js";
import {
  bucketCountWords,
  bucketName,
  CHECK_THE_LIST,
  EMPTY_BUCKET,
  repetitionWords,
} from "../breaks-words.js";
import { HoursDialog } from "../hours/hours-dialog.js";
import {
  uncoveredHoursWords,
  uncoveredWindowWords,
} from "../hours/hours-words.js";
import { SortBumpersButton } from "../sort-bumpers/sort-bumpers-button.js";
import { BucketRow } from "./bucket-row.js";
import { FindingBreaksNote } from "./finding-breaks-note.js";
import { useBucketWrite } from "./use-bucket-write.js";

/**
 * One bucket: what it holds, how much of it can air and when, **Hours…** and
 * **Remove** on each member, and **Add…**. Removing the last one is how a bucket is turned off, so
 * there is no switch. A refused removal is told here, beside the member it kept.
 */
export function BucketGroup({
  path,
  contents,
  stale,
  airingsPerDay,
  infomercialWindow,
  children,
  visible,
  changed,
  onDirtyChange,
  onFolderTyped,
  openProgram,
}: {
  /** Where this bucket is saved. */
  path: string;
  contents: ChannelBucket;
  /** Whether `contents` may be out of date, when nothing may be written from it. */
  stale: boolean;
  /** About how often each clip would air in a day, when that can be told. */
  airingsPerDay?: number | undefined;
  /** When infomercials air, once that is known. Their hours matter only within it. */
  infomercialWindow?: TimeWindow | undefined;
  /** What only this bucket has to set, below its list. */
  children?: ReactNode;
  visible: boolean;
  /** Reads the buckets again after a write, whatever came of it. */
  changed: () => void;
  /** Reports whether a folder is still being added, so closing the window asks first. */
  onDirtyChange: (dirty: boolean) => void;
  /** Follows a folder given a type here, which changes what is left to look up. */
  onFolderTyped: () => void;
  /** Opens another program: the picker needs Media Library, and a note Break Finder. */
  openProgram: (id: ProgramId) => void;
}) {
  const { bucket, members } = contents;
  const name = bucketName(bucket);
  const removal = useBucketWrite(path, contents, changed);
  const [adding, setAdding] = useState(false);
  const [settingHours, setSettingHours] = useState<ListedBucketMember>();
  const uncovered =
    bucket !== "infomercial"
      ? uncoveredHoursWords(contents)
      : infomercialWindow && uncoveredWindowWords(contents, infomercialWindow);
  const focus = useRowFocus();
  const locked = removal.pending || stale;
  // Saves the bucket without one of its members; the rest keep their order.
  const remove = (gone: ListedBucketMember) =>
    removal.write(members.filter((member) => member !== gone));
  return (
    <fieldset>
      <legend>{name}</legend>
      <div ref={focus.list} tabIndex={-1} className="bucket-contents">
        {members.length === 0 ? (
          <p className="secondary">{EMPTY_BUCKET}</p>
        ) : (
          <>
            <div className="table-scroll">
              <table aria-label={name}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th className="narrow-column">Kind</th>
                    <th className="narrow-column">Can air</th>
                    <th className="narrow-column" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => (
                    <BucketRow
                      key={memberKey(member.source)}
                      ref={focus.row}
                      member={member}
                      bucketLabel={name}
                      locked={locked}
                      onSetHours={() => {
                        // A failed removal is behind the owner once they go on.
                        removal.clearError();
                        setSettingHours(member);
                      }}
                      onRemove={() => void remove(member)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
            <p className="secondary">
              {bucketCountWords(contents)}
              {airingsPerDay !== undefined &&
                ` ${repetitionWords(contents.clipCount, airingsPerDay)}`}
            </p>
            {uncovered && <p className="warning-label">{uncovered}</p>}
          </>
        )}
      </div>
      {bucket === "commercial" && (
        <FindingBreaksNote
          isEmpty={members.length === 0}
          openBreakFinder={() => openProgram("break-finder")}
        />
      )}
      <RequestFeedback
        loading={removal.pending}
        error={removal.error}
        message={removal.error && CHECK_THE_LIST}
      />
      <div className="row-actions">
        {/* Never disabled over an old list: the dialog holds its own Add back,
            and gives this button the focus when it closes. */}
        <button
          type="button"
          onClick={() => {
            // A failed removal is behind the owner once they go on to add.
            removal.clearError();
            setAdding(true);
          }}
        >
          Add…
        </button>
        {bucket === "bumper" && (
          <SortBumpersButton
            path={path}
            clipCount={contents.clipCount}
            onClosed={changed}
          />
        )}
      </div>
      {children}
      {adding && (
        <AddToBucketDialog
          path={path}
          contents={contents}
          locked={locked}
          visible={visible}
          changed={changed}
          onDirtyChange={onDirtyChange}
          onFolderTyped={onFolderTyped}
          onClose={() => setAdding(false)}
          openProgram={openProgram}
        />
      )}
      {settingHours && (
        <HoursDialog
          path={path}
          contents={contents}
          member={settingHours}
          locked={locked}
          visible={visible}
          changed={changed}
          onClose={() => setSettingHours(undefined)}
        />
      )}
    </fieldset>
  );
}
