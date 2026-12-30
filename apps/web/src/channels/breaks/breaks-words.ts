import { CLIP_TYPE_LABELS } from "../../clip-types/clip-type-label.js";
import { displayCount } from "../../controls/formatting/display-count.js";
import { displayDuration } from "../../controls/formatting/display-duration.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import { ApiError } from "../../http/api-error.js";
import type {
  Bucket,
  BumperDirection,
  ChannelBucket,
  ListedBucketMember,
} from "../../http/contracts/channel-buckets.js";
import type { FoundMember } from "../../media-search/collection-or-item-search.js";

/** What the tab is for, above its buckets. */
export const BREAKS_INTRO =
  "What this channel airs around its shows. A kind with nothing in it never airs.";

/** Says under Commercials what adding the first of them starts. */
export const FINDING_BREAKS =
  "kraziTV will look for places to put these in this channel's shows. It runs in the background.";

/** What an empty bucket reads, which is also how it is turned off. */
export const EMPTY_BUCKET = "Nothing yet";

/**
 * Follows a change that failed. An answer that never came leaves open whether
 * it was saved, so this promises only that the list is read again.
 */
export const CHECK_THE_LIST =
  "This list is read again after a change fails. Check it before you try again.";

/** The same for adding, where the picker is in sight rather than the bucket's own list. */
export const CHECK_WHAT_WAS_ADDED =
  "Your picks are kept. Anything that was already added can't be checked above.";

/**
 * Words a refused addition. The server names a pick deleted since it was
 * listed in its own terms, and sending it again can never work, so the owner
 * reads which of the `sent` picks it is and what to do instead; any other
 * failure keeps its shared words.
 */
export function addFailure(
  error: Error | undefined,
  sent: readonly FoundMember[],
): Error | undefined {
  if (
    !(error instanceof ApiError) ||
    !["media_item_not_found", "media_collection_not_found"].includes(error.code)
  ) {
    return error;
  }
  const { mediaCollectionId, mediaItemIds } = error.details;
  const gone = sent.find(({ member }) =>
    member.kind === "collection"
      ? member.mediaCollectionId === mediaCollectionId
      : Array.isArray(mediaItemIds) &&
        mediaItemIds.includes(member.mediaItemId),
  );
  return new Error(
    gone
      ? `${gone.name} could not be added: it is no longer in your library, so nothing was saved. Remove it under Selected, then add the rest.`
      : "Something you picked is no longer in your library, so nothing was saved. Remove it under Selected, then add the rest.",
  );
}

/** Names a bucket for everything it holds, from the type words every screen shares. */
export function bucketName(bucket: Bucket): string {
  const label = CLIP_TYPE_LABELS[bucket];
  return bucket === "filler" ? label : `${label}s`;
}

/** Names a bucket inside a sentence, as in "mark this folder as station IDs". */
export function bucketNameInText(bucket: Bucket): string {
  return lowerFirst(bucketName(bucket));
}

/** Lowers only the first letter, so "Station ID" keeps its capitals. */
function lowerFirst(name: string): string {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/** Says why nothing can be added while the bucket's list may be out of date. */
export function waitingForBucketWords(bucket: Bucket): string {
  return `You can add once kraziTV has read ${bucketName(bucket)} again.`;
}

/** What one or several of a bucket's clips are called inside a sentence. */
function clipNoun(bucket: Bucket, count: number): string {
  if (bucket === "commercial") return count === 1 ? "ad" : "ads";
  if (bucket === "filler") return count === 1 ? "filler clip" : "filler clips";
  return count === 1
    ? lowerFirst(CLIP_TYPE_LABELS[bucket])
    : bucketNameInText(bucket);
}

/**
 * Says how much variety a filled bucket has, and how long it runs. "About", because kraziTV cannot
 * tell when two files hold the same ad; one file leaves no such doubt.
 */
export function bucketCountWords({
  bucket,
  clipCount,
  totalDurationMs,
}: ChannelBucket): string {
  if (clipCount === 0) return "Nothing here can air right now.";
  const total = `${displayDuration(totalDurationMs)} total`;
  if (clipCount === 1) return `1 ${clipNoun(bucket, 1)}, ${total}.`;
  return `About ${displayCount(clipCount)} different ${clipNoun(bucket, clipCount)}, ${total}.`;
}

/** Says what a member is, which its name alone may not. */
export function memberKindWords({ source }: ListedBucketMember): string {
  return source.kind === "collection" ? "Collection" : "File";
}

/**
 * Says why a member gives fewer clips than it holds, or nothing when there is
 * nothing the owner should know. Files that are too short are named even
 * beside others that air, because they never will; unplayable ones only when
 * nothing else explains why the member gives none.
 */
export function leftOutWords({
  source,
  itemCount,
  clipCount,
  tooShortCount,
}: ListedBucketMember): string | undefined {
  if (itemCount === 0) return "Nothing in it yet";
  if (tooShortCount > 0) {
    const are = tooShortCount === 1 ? "is" : "are";
    return `${filesWords(tooShortCount)} ${are} shorter than 3 seconds, too short to air`;
  }
  if (clipCount > 0) return undefined;
  if (source.kind === "media_item") {
    return "This file can't be played right now";
  }
  return itemCount === 1
    ? "Its only file can't be played right now"
    : `None of its ${filesWords(itemCount)} can be played right now`;
}

/** What sorting bumpers does, and that it reaches past this channel. */
export const SORT_BUMPERS_INTRO =
  "Say which bumpers lead into a break and which lead back to the show. Your choice belongs to the file, so it applies on every channel that airs it.";

/** Shown while the list has more than one page, since turning one clears the ticks. */
export const TICKS_COVER_ONE_PAGE =
  "Ticked files are set one page at a time. Turning the page clears the ticks.";

/** What the list reads once nothing is left in it. */
export const NO_BUMPERS =
  "No bumpers here can air right now. Close this to see why.";

/** Said when a list read again no longer shows every ticked file. */
export const TICKED_FILES_LEFT =
  "Some files you ticked are no longer on this page, so they won't be changed.";

/** The ways a bumper can face, in the order they are offered. */
export const BUMPER_DIRECTIONS: readonly BumperDirection[] = [
  "out",
  "in",
  null,
];

/** Names the way a bumper faces, by when it airs. */
export function bumperDirectionWords(direction: BumperDirection): string {
  if (direction === null) return "Either";
  return direction === "out" ? "Going to a break" : "Coming back";
}

/** Leads the buttons that set every ticked file, or says how to use them. */
export function setTickedWords(count: number): string {
  return count === 0
    ? "Tick files to set them together."
    : `Set ${filesWords(count)} to:`;
}

/** Tells what setting the ticked files did, since their ticks are gone. */
export function bumpersSetWords(
  count: number,
  direction: BumperDirection,
): string {
  return `${filesWords(count)} set to ${bumperDirectionWords(direction)}.`;
}

/**
 * Words a refusal over a file deleted since the list was read, which the
 * server refuses the whole write for. Any other error keeps its own words.
 */
export function bumperSaveError(error: Error | undefined): Error | undefined {
  return error instanceof ApiError && error.code === "media_item_not_found"
    ? new Error(
        "Some of these files are no longer in your library, so nothing was saved.",
      )
    : error;
}
