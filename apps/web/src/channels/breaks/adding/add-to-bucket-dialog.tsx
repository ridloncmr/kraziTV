import { useEffect, useRef, useState } from "react";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../../controls/dialogs/window-dialog.js";
import type { ProgramId } from "../../../desktop/contracts.js";
import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import type { MediaCollectionSummary } from "../../../http/contracts/collections.js";
import { useResource } from "../../../http/resources/use-resource.js";
import {
  CollectionOrItemSearch,
  type FoundMember,
  memberKey,
} from "../../../media-search/collection-or-item-search.js";
import { SelectedPicks } from "../../lineup/picks/selected-picks.js";
import {
  addFailure,
  bucketName,
  CHECK_WHAT_WAS_ADDED,
} from "../breaks-words.js";
import { useBucketWrite } from "../bucket/use-bucket-write.js";

/**
 * Adds collections and single files to the end of one bucket, in the order
 * picked. The picker starts on the bucket's own type, and once that is cleared
 * offers everything, since a bucket takes any type. A failed write keeps the
 * dialog and its picks; `contents` is then read again under it, and a pick the
 * bucket turns out to hold already is no longer one to add.
 */
export function AddToBucketDialog({
  path,
  contents,
  locked,
  visible,
  changed,
  onClose,
  openProgram,
}: {
  /** Where the bucket is saved. */
  path: string;
  contents: ChannelBucket;
  /** Whether nothing may be written from `contents`, which may be out of date. */
  locked: boolean;
  visible: boolean;
  /** Reads the buckets again after a write, whatever came of it. */
  changed: () => void;
  onClose: () => void;
  /** Opens another program, which the picker needs for Media Library. */
  openProgram: (id: ProgramId) => void;
}) {
  const { bucket, members } = contents;
  const name = bucketName(bucket);
  const saving = useBucketWrite(path, contents, changed);
  // Read on opening, so a type just set in Media Library already counts.
  const collections = useResource<MediaCollectionSummary[]>(
    "/media-collections",
    visible,
  );
  const [picks, setPicks] = useState<FoundMember[]>([]);
  // The picks as last sent, so a refusal can name one of them even after the
  // owner changes the list.
  const [sent, setSent] = useState<readonly FoundMember[]>([]);
  const held = new Map(
    members.map(({ source }) => [memberKey(source), `already in ${name}`]),
  );
  const adding = picks.filter(({ member }) => !held.has(memberKey(member)));
  // Removes one pick, from its result's checkbox or the selected list.
  const drop = (found: FoundMember) =>
    setPicks((current) =>
      current.filter(
        (pick) => memberKey(pick.member) !== memberKey(found.member),
      ),
    );
  // Saving switches every control off, which would drop the focus out of the
  // dialog, so it waits with the outcome. A failure lands there, below the
  // picker and behind the buttons unless it is brought into sight.
  const outcome = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (saving.error) outcome.current?.scrollIntoView({ block: "nearest" });
  }, [saving.error]);
  const canAdd = adding.length > 0 && !locked && !saving.pending;
  // Saves what the bucket holds followed by the picks, which may air any time.
  const add = () => {
    const added = adding.map(({ member }) => ({ source: member, hours: null }));
    setSent(adding);
    outcome.current?.focus();
    void saving.write([...members, ...added], onClose);
  };
  return (
    <WindowDialog
      title={`Add to ${name}`}
      busy={saving.pending}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (canAdd) add();
        }}
      >
        <fieldset disabled={saving.pending}>
          <CollectionOrItemSearch
            collections={collections.data}
            checked={new Set(adding.map(({ member }) => memberKey(member)))}
            unavailable={held}
            clipType={bucket}
            visible={visible}
            openProgram={openProgram}
            onToggle={(found, checked) =>
              checked ? setPicks((current) => [...current, found]) : drop(found)
            }
          />
          <RequestFeedback
            loading={collections.loading}
            error={collections.error}
          />
          <SelectedPicks picks={adding} onRemove={drop} />
        </fieldset>
        <div ref={outcome} tabIndex={-1}>
          <RequestFeedback
            loading={saving.pending}
            error={addFailure(saving.error, sent)}
            message={saving.error && CHECK_WHAT_WAS_ADDED}
          />
        </div>
        {locked && !saving.pending && (
          <p className="secondary">
            You can add once kraziTV has read {name} again.
          </p>
        )}
        <div className="dialog-actions">
          <button type="submit" disabled={!canAdd}>
            {adding.length === 0 ? "Add" : `Add (${adding.length})`}
          </button>
          <button type="button" disabled={saving.pending} onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </WindowDialog>
  );
}
