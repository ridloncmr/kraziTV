import { useState } from "react";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../../controls/dialogs/window-dialog.js";
import type { ProgramId } from "../../../desktop/contracts.js";
import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import type { MediaCollectionSummary } from "../../../http/contracts/collections.js";
import { RefreshScope } from "../../../http/resources/refresh-scope.js";
import { useResource } from "../../../http/resources/use-resource.js";
import type { PickedFolder } from "../../../media-folders/folder-picker.js";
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
  waitingForBucketWords,
} from "../breaks-words.js";
import { useBucketWrite } from "../bucket/use-bucket-write.js";
import { AddFolderDialog } from "./add-folder-dialog.js";
import { useOutcomeFocus } from "../bucket/use-outcome-focus.js";

/**
 * Adds collections and single files to the end of one bucket, in the order
 * picked. The picker starts on the bucket's own type, and once that is cleared
 * offers everything, since a bucket takes any type. A failed write keeps the
 * dialog and its picks; `contents` is then read again under it, and a pick the
 * bucket turns out to hold already is no longer one to add. A folder is added
 * by a dialog of its own at once, which leaves this one open only for picks
 * still waiting.
 */
export function AddToBucketDialog({
  path,
  contents,
  locked,
  visible,
  changed,
  onDirtyChange,
  onFolderTyped,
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
  /** Reports whether a folder is still being added, so closing the window asks first. */
  onDirtyChange: (dirty: boolean) => void;
  /** Follows a folder given a type here, which changes what is left to look up. */
  onFolderTyped: () => void;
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
  // The folder a collection is being made from, while its dialog is open.
  const [folder, setFolder] = useState<PickedFolder>();
  // The collection a folder just added, told while other picks still wait.
  const [addedName, setAddedName] = useState<string>();
  const outcome = useOutcomeFocus(saving.error);
  const canAdd = adding.length > 0 && !locked && !saving.pending;
  // Saves what the bucket holds followed by the picks, which may air any time.
  const add = () => {
    const added = adding.map(({ member }) => ({ source: member, hours: null }));
    setSent(adding);
    setAddedName(undefined);
    outcome.current?.focus();
    void saving.write([...members, ...added], onClose);
  };
  /** Goes back to the picker, whose lists the folder's writes may have changed. */
  const closeFolder = () => {
    setFolder(undefined);
    collections.refresh();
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
          {/* Reads what is listed again once the folder dialog closes. */}
          <RefreshScope active={folder === undefined}>
            <CollectionOrItemSearch
              collections={collections.data}
              checked={new Set(adding.map(({ member }) => memberKey(member)))}
              unavailable={held}
              clipType={bucket}
              visible={visible}
              openProgram={openProgram}
              onPickFolder={(picked) => {
                saving.clearError();
                setAddedName(undefined);
                setFolder(picked);
              }}
              onToggle={(found, checked) =>
                checked
                  ? setPicks((current) => [...current, found])
                  : drop(found)
              }
            />
          </RefreshScope>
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
            message={
              saving.error
                ? CHECK_WHAT_WAS_ADDED
                : addedName &&
                  `“${addedName}” was added to ${name}. Click Add to add what you selected too.`
            }
          />
        </div>
        {locked && !saving.pending && (
          <p className="secondary">{waitingForBucketWords(bucket)}</p>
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
      {/* Outside the form, or its own submit would send this one too. */}
      {folder && (
        <AddFolderDialog
          folder={folder}
          path={path}
          contents={contents}
          collections={collections}
          locked={locked}
          visible={visible}
          changed={changed}
          onDirtyChange={onDirtyChange}
          onTyped={onFolderTyped}
          onAdded={({ id, name: collectionName }) => {
            const key = memberKey({
              kind: "collection",
              mediaCollectionId: id,
            });
            if (adding.every(({ member }) => memberKey(member) === key))
              return onClose();
            setAddedName(collectionName);
            closeFolder();
          }}
          onClose={closeFolder}
        />
      )}
    </WindowDialog>
  );
}
