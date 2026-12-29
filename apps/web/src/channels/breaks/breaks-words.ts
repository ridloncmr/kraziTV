import { CLIP_TYPE_LABELS } from "../../clip-types/clip-type-label.js";
import { displayCount } from "../../controls/formatting/display-count.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import type {
  Bucket,
  ChannelBucket,
  ListedBucketMember,
} from "../../http/contracts/channel-buckets.js";

/** What the tab is for, above its buckets. */
export const BREAKS_INTRO =
  "What this channel airs around its shows. A kind with nothing in it never airs.";

/** What an empty bucket reads, which is also how it is turned off. */
export const EMPTY_BUCKET = "Nothing yet";

/** Names a bucket for everything it holds, from the type words every screen shares. */
export function bucketName(bucket: Bucket): string {
  const label = CLIP_TYPE_LABELS[bucket];
  return bucket === "filler" ? label : `${label}s`;
}

/** What one or several of a bucket's clips are called inside a sentence. */
function clipNoun(bucket: Bucket, count: number): string {
  if (bucket === "commercial") return count === 1 ? "ad" : "ads";
  if (bucket === "filler") return count === 1 ? "filler clip" : "filler clips";
  const name = count === 1 ? CLIP_TYPE_LABELS[bucket] : bucketName(bucket);
  // Only the first letter, so "Station ID" keeps its capitals.
  return name.charAt(0).toLowerCase() + name.slice(1);
}

/**
 * Says how much variety a filled bucket has. "About", because kraziTV cannot
 * tell when two files hold the same ad; one file leaves no such doubt.
 */
export function bucketCountWords({ bucket, clipCount }: ChannelBucket): string {
  if (clipCount === 0) return "Nothing here can air right now.";
  if (clipCount === 1) return `1 ${clipNoun(bucket, 1)}.`;
  return `About ${displayCount(clipCount)} different ${clipNoun(bucket, clipCount)}.`;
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
