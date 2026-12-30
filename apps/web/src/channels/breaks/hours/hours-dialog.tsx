import { useId, useRef, useState } from "react";
import { CheckboxOption } from "../../../controls/checkbox-option/checkbox-option.js";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../../controls/dialogs/window-dialog.js";
import {
  toTimeWindow,
  toTimeWindowDraft,
} from "../../../controls/time-window/time-window.js";
import { TimeWindowFields } from "../../../controls/time-window/time-window-fields.js";
import type {
  ChannelBucket,
  ListedBucketMember,
} from "../../../http/contracts/channel-buckets.js";
import { memberKey } from "../../../media-search/collection-or-item-search.js";
import { useProgrammingTimezone } from "../../../programming-timezone/use-programming-timezone.js";
import { bucketName } from "../breaks-words.js";
import { useBucketWrite } from "../bucket/use-bucket-write.js";

/**
 * Sets when one member of a bucket may air. A failed write keeps the dialog
 * and what was chosen; `contents` is then read again under it, so the next
 * **OK** changes this member in the bucket as it is by then.
 */
export function HoursDialog({
  path,
  contents,
  member,
  locked,
  visible,
  changed,
  onClose,
}: {
  /** Where the bucket is saved. */
  path: string;
  contents: ChannelBucket;
  /** The member as it was when the dialog opened. */
  member: ListedBucketMember;
  /** Whether nothing may be written from `contents`, which may be out of date. */
  locked: boolean;
  visible: boolean;
  /** Reads the buckets again after a write, whatever came of it. */
  changed: () => void;
  onClose: () => void;
}) {
  const { bucket, members } = contents;
  const name = bucketName(bucket);
  const key = memberKey(member.source);
  const saving = useBucketWrite(path, contents, changed);
  const timezone = useProgrammingTimezone(visible);
  const choice = useId();
  const [limited, setLimited] = useState(member.hours !== null);
  const [draft, setDraft] = useState(() => toTimeWindowDraft(member.hours));
  // Saving switches every control off, which would drop the focus out of the
  // dialog, so it waits with the outcome.
  const outcome = useRef<HTMLDivElement>(null);
  const isGone = !members.some(({ source }) => memberKey(source) === key);
  // Could mean no time at all or all day, so the server refuses it as well.
  const isSameTime = limited && draft.start !== "" && draft.start === draft.end;
  const canSave = !isGone && !isSameTime && !locked && !saving.pending;
  // Saves the bucket with only this member's hours changed.
  const save = () => {
    const hours = limited ? toTimeWindow(draft) : null;
    outcome.current?.focus();
    void saving.write(
      members.map((each) =>
        memberKey(each.source) === key ? { ...each, hours } : each,
      ),
      onClose,
    );
  };
  return (
    <WindowDialog
      title={`Hours for ${member.name}`}
      busy={saving.pending}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) save();
        }}
      >
        <fieldset disabled={saving.pending} className="form-stack">
          <div
            role="radiogroup"
            aria-label="When it can air"
            className="field-group"
          >
            <CheckboxOption
              radio={choice}
              label="Any time"
              description="Day or night."
              checked={!limited}
              onChange={() => setLimited(false)}
            />
            <CheckboxOption
              radio={choice}
              label="Only during certain hours"
              description="Keeps late-night ads off during the day, for example."
              checked={limited}
              onChange={() => setLimited(true)}
            />
          </div>
          {limited && (
            <TimeWindowFields
              startLabel="From"
              endLabel="To"
              hint={
                <>
                  Hours that end before they start run past midnight.
                  {timezone.data &&
                    ` Times follow the server's programming timezone, ${timezone.data.programmingTimezone}, not this browser's.`}
                </>
              }
              value={draft}
              onChange={setDraft}
            />
          )}
        </fieldset>
        {isSameTime && (
          <p role="alert" className="error-message">
            From and To are the same time. Pick two different times, or choose
            Any time.
          </p>
        )}
        <div ref={outcome} tabIndex={-1}>
          <RequestFeedback
            loading={saving.pending}
            error={saving.error}
            message={
              saving.error && !isGone
                ? "What you chose here is kept. Click OK to try again."
                : undefined
            }
          />
        </div>
        {isGone && (
          <p role="alert" className="error-message">
            {member.name} is no longer in {name}, so it can&rsquo;t have hours
            there.
          </p>
        )}
        {locked && !saving.pending && (
          <p className="secondary">
            You can save once kraziTV has read {name} again.
          </p>
        )}
        <div className="dialog-actions">
          <button type="submit" disabled={!canSave}>
            OK
          </button>
          <button type="button" disabled={saving.pending} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </WindowDialog>
  );
}
