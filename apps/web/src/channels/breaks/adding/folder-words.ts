import { fileName } from "../../../controls/formatting/file-name.js";
import { filesWords } from "../../../controls/formatting/files-words.js";
import {
  CANT_REACH_WORDS,
  UNREACHABLE_SENTENCE,
} from "../../../http/api-client.js";
import { ApiError } from "../../../http/api-error.js";
import type { Bucket } from "../../../http/contracts/channel-buckets.js";
import { refusalWords } from "../../../http/refusal-words.js";
import type { PickedFolder } from "../../../media-folders/folder-picker.js";
import { bucketName, bucketNameInText } from "../breaks-words.js";

/** The writes that add a folder to a bucket, in the order they are sent. */
export type FolderStage = "type" | "collection" | "bucket";

/** The longest name the server takes for a collection; a folder's can be longer. */
const NAME_LIMIT = 120;

/** Adds a mark to a name, cutting both to the limit so that the mark is never lost. */
function withMark(name: string, mark: string): string {
  const suffix = ` (${mark.slice(0, NAME_LIMIT / 2)})`;
  return name.slice(0, NAME_LIMIT - suffix.length).trimEnd() + suffix;
}

/**
 * Names a new collection for its folder. A name another collection has gets
 * the media root's name added, then the folders above it too, as with two
 * folders named Ads in one media root, then the root's whole path, as with two
 * roots of one name. A number settles what is left. Names are cut before they
 * are compared, or two long ones could end up the same.
 */
export function folderCollectionName(
  { trail }: PickedFolder,
  taken: readonly string[],
): string {
  const [rootPath, ...below] = trail;
  const root = fileName(rootPath) || rootPath;
  const own = below.at(-1) ?? root;
  const inRoot = below.join("/");
  const names = [
    own,
    ...(below.length === 0
      ? [rootPath]
      : [
          withMark(own, root),
          withMark(inRoot, root),
          withMark(inRoot, rootPath),
        ]),
  ].map((name) => name.slice(0, NAME_LIMIT).trim());
  const used = new Set(taken.map((name) => name.toLowerCase()));
  const isFree = (name: string) => !used.has(name.toLowerCase());
  const free = names.find(isFree);
  if (free !== undefined) return free;
  let count = 2;
  while (!isFree(withMark(own, String(count)))) count += 1;
  return withMark(own, String(count));
}

/** Says what adding the folder will do, before the owner does it. */
export function folderReachWords(
  { itemCount }: PickedFolder,
  name: string,
  bucket: Bucket,
): string {
  const files =
    itemCount === 1
      ? "the 1 file"
      : itemCount === 2
        ? "both files"
        : `all ${filesWords(itemCount)}`;
  return `Makes the collection “${name}” from ${files} in this folder and the folders below it, and adds it to ${bucketName(bucket)}. New files there join it after a scan.`;
}

/** The same when the folder already has its collection, which is added as it is. */
export function existingCollectionWords(name: string, bucket: Bucket): string {
  return `“${name}” is already a collection of this folder and the folders below it, so it is added to ${bucketName(bucket)}. New files there join it after a scan.`;
}

/** Says why there is nothing to do for a folder whose collection the bucket holds. */
export function alreadyAddedWords(name: string, bucket: Bucket): string {
  return `“${name}”, the collection of this folder, is already in ${bucketName(bucket)}.`;
}

/**
 * Explains the box that types the folder, and why it starts unticked over files
 * that are matched, or when kraziTV could not find out, as `undefined` says.
 */
export function markFolderWords(hasMatches: boolean | undefined): string {
  const effect =
    "kraziTV counts these files as shows now. Marked, they are no longer looked up on TMDB. A file or folder inside that has a type of its own keeps it.";
  if (hasMatches === undefined) {
    return `This starts unticked because kraziTV could not find out whether TMDB knows any of these files. Leave it unticked if they are real shows. ${effect}`;
  }
  return hasMatches
    ? `This starts unticked because TMDB knows some of these files, so they may be real shows. ${effect}`
    : effect;
}

/**
 * Words a failure by the write it stopped at, since the ones before it stand
 * and are not undone, then why, and what trying again does.
 */
export function folderFailure(
  error: Error | undefined,
  stage: FolderStage,
  {
    bucket,
    name,
    isMarked,
  }: {
    bucket: Bucket;
    /** The folder's collection. */
    name: string;
    /** Whether this dialog has already typed the folder. */
    isMarked: boolean;
  },
): Error | undefined {
  if (!error) return undefined;
  const marked = isMarked
    ? `The folder is marked as ${bucketNameInText(bucket)}. `
    : "";
  const stopped = {
    type: `Marking the folder as ${bucketNameInText(bucket)} failed, so no collection was made.`,
    collection: `${marked}Making its collection failed, so nothing was added.`,
    bucket: `${marked}The collection “${name}” is ready, but adding it to ${bucketName(bucket)} failed.`,
  }[stage];
  return new Error(`${stopped} ${reasonWords(error, bucket)}`);
}

/** Words the refusals these writes meet in terms of the folder and the bucket; any other keeps its shared words. */
function reasonWords(error: Error, bucket: Bucket): string {
  // The shared sentence ends in a Refresh, which this dialog lacks once its lists are read.
  if (error.message === UNREACHABLE_SENTENCE) {
    return `${CANT_REACH_WORDS}. Check that it is running, then try again.`;
  }
  switch (error instanceof ApiError ? error.code : undefined) {
    case "folder_not_found":
    case "media_root_not_found":
      return "This folder has no cataloged files any more. Close this and choose another.";
    case "bucket_out_of_date":
      return `${bucketName(bucket)} was changed somewhere else at the same time. Try again to add to what it holds now.`;
    case "media_collection_not_found":
    case "media_item_not_found":
      return `Something in ${bucketName(bucket)} has just left your library. Try again.`;
    default:
      return refusalWords(error) ?? error.message;
  }
}
