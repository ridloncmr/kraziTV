import { useState } from "react";
import type { ChannelBucket } from "../../../http/contracts/channel-buckets.js";
import type { MediaCollection } from "../../../http/contracts/collections.js";
import { useMutation } from "../../../http/resources/use-resource.js";
import type { PickedFolder } from "../../../media-folders/folder-picker.js";
import { memberKey } from "../../../media-search/collection-or-item-search.js";
import { useBucketWrite } from "../bucket/use-bucket-write.js";
import type { FolderStage } from "./folder-words.js";

/** A collection as a bucket's source. */
const sourceOf = ({ id }: Pick<MediaCollection, "id">) => ({
  kind: "collection" as const,
  mediaCollectionId: id,
});

/** Whether the bucket holds a collection already, when the server would refuse it a second time. */
export function holdsCollection(
  { members }: ChannelBucket,
  collection: Pick<MediaCollection, "id">,
): boolean {
  const key = memberKey(sourceOf(collection));
  return members.some(({ source }) => memberKey(source) === key);
}

/**
 * Adds a folder to a bucket in up to three writes: its type, its collection,
 * and the bucket. Each waits for the one before, and a failure stops there with
 * what was done left standing. Every one can be sent again: the server gives
 * back the collection a folder already has, so trying again carries on. Like a
 * bucket's own write, closing the window does not stop them halfway.
 */
export function useAddFolder(
  /** Where the bucket is saved. */
  path: string,
  contents: ChannelBucket,
  /** Reads the buckets again after a write to this one, whatever came of it. */
  changed: () => void,
  /** Follows a write of the folder's type, which changes what is left to look up. */
  onTyped: () => void,
) {
  const request = useMutation({ outlivesClose: true });
  const bucketWrite = useBucketWrite(path, contents, changed);
  // Spans all three, so nothing is offered in the moment between two of them.
  const [pending, setPending] = useState(false);
  const [stage, setStage] = useState<FolderStage>("type");
  const [isMarked, setIsMarked] = useState(false);
  const [made, setMade] = useState<MediaCollection>();

  /** Sends what is asked for, and calls `onAdded` only once the bucket holds the collection. */
  async function add(
    { mediaRootId, path: folderPath }: PickedFolder,
    name: string,
    marks: boolean,
    onAdded: (collection: MediaCollection) => void,
  ): Promise<void> {
    setPending(true);
    try {
      if (marks) {
        setStage("type");
        const failed = await request.run(
          "/media-items/folder/clip-type",
          "PUT",
          { mediaRootId, path: folderPath, clipType: contents.bucket },
          () => setIsMarked(true),
        );
        // Whatever came of it, since a lost answer leaves open what was saved.
        onTyped();
        if (failed) return;
      }
      setStage("collection");
      let collection: MediaCollection | undefined;
      await request.run<MediaCollection>(
        "/media-collections",
        "POST",
        { name, criterion: { kind: "folder", mediaRootId, path: folderPath } },
        (answered) => {
          collection = answered;
        },
      );
      if (!collection) return;
      const added = collection;
      setMade(added);
      // The list on screen may not have shown that this is the folder's collection.
      if (holdsCollection(contents, added)) return onAdded(added);
      setStage("bucket");
      await bucketWrite.write(
        [...contents.members, { source: sourceOf(added), hours: null }],
        () => onAdded(added),
      );
    } finally {
      setPending(false);
    }
  }
  return {
    add,
    pending,
    /** The write last sent, which `error` is about. */
    stage,
    error: stage === "bucket" ? bucketWrite.error : request.error,
    /** Whether the folder has been given the bucket's type here. */
    isMarked,
    /** The folder's collection, once the server has answered with it. */
    made,
  };
}
