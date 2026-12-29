// Wire shapes of `GET /channels/:id/buckets` and `PUT /channels/:id/buckets/:bucket`.
import type { ClipType } from "./media.js";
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
}

/** One bucket with its members in saved order; one without any is off. */
export interface ChannelBucket {
  bucket: Bucket;
  /** Names exactly what it holds, for a write to send back. */
  fingerprint: string;
  /** Each file counted once, however many members hold it. */
  clipCount: number;
  /** How long those files run together. */
  totalDurationMs: number;
  members: ListedBucketMember[];
}
