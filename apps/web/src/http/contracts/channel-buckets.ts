// Wire shapes of a channel's buckets under `/channels/:id/buckets`, and of the way its bumpers face.
import type { ClipType, MediaItem } from "./media.js";
import type { AssignmentMember, RuleSettings } from "./programming.js";

/** One of a channel's six buckets, named for the clip type it airs. */
export type Bucket = Exclude<ClipType, "show">;

/** What the owner saves for one thing in a bucket; the server refuses any other field. */
export interface BucketMember {
  source: AssignmentMember;
  /** Local hours it may air in; null means any time. */
  hours: RuleSettings["window"];
}

/** What a `PUT` sends: the whole bucket, and which list it was made from. */
export interface BucketWrite {
  /** The bucket's own, as read; the server refuses a write whose bucket has changed since. */
  fingerprint: string;
  members: BucketMember[];
}

/** A bucket member as listed, with its name and how much of what it holds can air. */
export interface ListedBucketMember extends BucketMember {
  name: string;
  /** Every file it holds, whether or not it can air. */
  itemCount: number;
  /** How many of them it gives the bucket. */
  clipCount: number;
  /** How many could be played, and are left out only for being too short. */
  tooShortCount: number;
  /** How many of its `clipCount` are longer than the infomercial window; only in Infomercials. */
  tooLongForWindowCount?: number;
}

/** One bucket with its members in saved order; one without any is off. */
export interface ChannelBucket {
  bucket: Bucket;
  /** Names exactly what it holds, for a write to send back. */
  fingerprint: string;
  /**
   * Each file that can air counted once, however many members hold it. One too
   * long for the infomercial window is not in Infomercials' count.
   */
  clipCount: number;
  /** How long those files run together. */
  totalDurationMs: number;
  members: ListedBucketMember[];
  /**
   * Whether anything in Infomercials is a program that fits between **From** and
   * **To**, whatever its hours; only on that bucket.
   */
  givesWindow?: boolean;
}

/** Whether a bumper leads out to a break or back in from one; null is either. */
export type BumperDirection = "out" | "in" | null;

/** A clip the Bumpers bucket can air, with the way the file itself faces. */
export interface Bumper extends MediaItem {
  bumperDirection: BumperDirection;
}

/** `GET /channels/:id/buckets/bumper/clips`: one page, and how many the bucket can air in all. */
export interface BumperPage {
  items: Bumper[];
  total: number;
}

/** What `POST /media-items/bumper-directions/batch` takes; one unknown file refuses it whole. */
export interface BumperDirectionWrite {
  mediaItemIds: string[];
  bumperDirection: BumperDirection;
}
