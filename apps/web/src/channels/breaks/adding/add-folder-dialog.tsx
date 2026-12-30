import { useState } from "react";
import { SKIPPED_ON_AIR_WORDS } from "../../../clip-types/skipped-on-air-words.js";
import { RequestFeedback } from "../../../controls/dialogs/request-feedback.js";
import { WindowDialog } from "../../../controls/dialogs/window-dialog.js";
import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import type {
  MediaCollection,
  MediaCollectionSummary,
} from "../../../http/contracts/collections.js";
import type { MediaFilter } from "../../../http/contracts/media.js";
import type { PickedFolder } from "../../../media-folders/folder-picker.js";
import { useMediaItemPage } from "../../../media-search/use-media-item-page.js";
import {
  bucketName,
  bucketNameInText,
  waitingForBucketWords,
} from "../breaks-words.js";
import {
  alreadyAddedWords,
  existingCollectionWords,
  folderCollectionName,
  folderFailure,
  folderReachWords,
  markFolderWords,
} from "./folder-words.js";
import { holdsCollection, useAddFolder } from "./use-add-folder.js";
import { useOutcomeFocus } from "./use-outcome-focus.js";

/** Keeps files whose TMDB match was accepted, which are likely real shows. */
const MATCHED: MediaFilter = { matchState: ["matched"] };

/**
 * Says what making a collection from one folder will do, and does it: the
 * collection joins the end of the bucket and keeps itself up to date. A folder
 * whose files count as shows can be given the bucket's type along with it,
 * ticked from the start unless a file in it is matched on TMDB. A failure keeps
 * the dialog, says how far it got, and lets the owner try the rest again.
 */
export function AddFolderDialog({
  folder,
  path,
  contents,
  collections,
  locked,
  visible,
  changed,
  onTyped,
  onAdded,
  onClose,
}: {
  folder: PickedFolder;
  /** Where the bucket is saved. */
  path: string;
  contents: ChannelBucket;
  /** Every collection, for the folder's own and the names in use; undefined until read. */
  collections: readonly MediaCollectionSummary[] | undefined;
  /** Whether nothing may be written from `contents`, which may be out of date. */
  locked: boolean;
  visible: boolean;
  /** Reads the buckets again after a write, whatever came of it. */
  changed: () => void;
  /** Follows the folder's new type, which changes what is left to look up. */
  onTyped: () => void;
  /** Called once the bucket holds the folder's collection. */
  onAdded: (collection: MediaCollection) => void;
  onClose: () => void;
}) {
  const { bucket } = contents;
  const adding = useAddFolder(path, contents, changed, onTyped);
  const canMark = folder.clipType === "show" && !adding.isMarked;
  const matched = useMediaItemPage("", 1, visible && canMark, {
    filter: MATCHED,
    folder,
  });
  const hasMatches = (matched.data?.total ?? 0) > 0;
  // Until the owner decides, the box follows the answer; without one it stays
  // unticked, since typing real shows is the worse mistake.
  const [choice, setChoice] = useState<boolean>();
  const isTicked = choice ?? (matched.data !== undefined && !hasMatches);
  const isAsking = canMark && !matched.data && !matched.error;
  const own =
    adding.made ??
    collections?.find(
      ({ criterion }) =>
        criterion?.kind === "folder" && criterion.path === folder.path,
    );
  const name =
    own?.name ??
    folderCollectionName(
      folder,
      (collections ?? []).map((collection) => collection.name),
    );
  const isAdded = own !== undefined && holdsCollection(contents, own);
  const outcome = useOutcomeFocus(adding.error);
  const canAdd =
    collections !== undefined &&
    !isAsking &&
    !isAdded &&
    !locked &&
    !adding.pending;
  return (
    <WindowDialog
      title="Make a collection from this folder"
      busy={adding.pending}
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!canAdd) return;
          outcome.current?.focus();
          void adding.add(folder, name, canMark && isTicked, onAdded);
        }}
      >
        <fieldset disabled={adding.pending}>
          <p>
            <strong>{folder.path}</strong>
          </p>
          {collections && (
            <p>
              {isAdded
                ? alreadyAddedWords(name, bucket)
                : own
                  ? existingCollectionWords(name, bucket)
                  : folderReachWords(folder, name, bucket)}
            </p>
          )}
          {canMark && !isAdded && (
            <>
              <label className="choice">
                <input
                  type="checkbox"
                  checked={isTicked}
                  disabled={isAsking}
                  onChange={(event) => setChoice(event.target.checked)}
                />
                Also mark this folder as {bucketNameInText(bucket)}
              </label>
              {!isAsking && (
                <p className="secondary">{markFolderWords(hasMatches)}</p>
              )}
              <p className="secondary">{SKIPPED_ON_AIR_WORDS}</p>
            </>
          )}
        </fieldset>
        <div ref={outcome} tabIndex={-1}>
          <RequestFeedback
            loading={adding.pending || isAsking || collections === undefined}
            error={
              folderFailure(adding.error, adding.stage, {
                bucket,
                name,
                isMarked: adding.isMarked,
              }) ?? (canMark ? matched.error : undefined)
            }
          />
        </div>
        {locked && !adding.pending && (
          <p className="secondary">{waitingForBucketWords(bucket)}</p>
        )}
        <div className="dialog-actions">
          <button type="submit" disabled={!canAdd}>
            Add to {bucketName(bucket)}
          </button>
          <button type="button" disabled={adding.pending} onClick={onClose}>
            {isAdded ? "Close" : "Cancel"}
          </button>
        </div>
      </form>
    </WindowDialog>
  );
}
