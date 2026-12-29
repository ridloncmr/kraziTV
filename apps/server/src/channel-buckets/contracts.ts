import type { CalendarConditions } from "@krazitv/krazi-brain";
import { CLIP_TYPES, type ClipType } from "@krazitv/media";

import type {
  MemberSource,
  UnknownMemberResult,
} from "../programming-assignments/contracts.js";

/** One of a channel's six buckets, named for the clip type it airs. */
export type Bucket = Exclude<ClipType, "show">;

/** Every bucket, in the order the owner sees them. */
export const BUCKETS: readonly Bucket[] = CLIP_TYPES.filter(
  (type) => type !== "show",
);

/** One thing a bucket holds, and when it may air. */
export interface BucketMember {
  source: MemberSource;
  /** Local hours in the programming timezone; null means any time. */
  hours: CalendarConditions["window"];
}

/** One bucket with its members in saved order; one without any is off. */
export interface BucketContents {
  bucket: Bucket;
  members: BucketMember[];
}

export type ReplaceBucketResult =
  | { kind: "replaced" | "unchanged"; contents: BucketContents }
  | { kind: "channel_not_found" }
  | UnknownMemberResult;
