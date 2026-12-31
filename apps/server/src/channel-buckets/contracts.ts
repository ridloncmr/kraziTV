import type { BumperClip, CalendarConditions } from "@krazitv/krazi-brain";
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
interface BucketContents {
  bucket: Bucket;
  members: BucketMember[];
}

/** What a write makes of one bucket, and the list it was built from. */
export interface BucketWrite {
  /** The fingerprint the bucket was read with. */
  fingerprint: string;
  members: BucketMember[];
}

/** A member with its name and how much of what it holds can air. */
export interface ResolvedMember extends BucketMember {
  /** The collection's name, or the file's title. */
  name: string;
  /** Every item it holds, whether or not it can air. */
  itemCount: number;
  /** How many of them it gives the bucket as clips. */
  clipCount: number;
  /** How many could be played, and are left out only for being too short. */
  tooShortCount: number;
  /**
   * Only in the Infomercials bucket: how many of its clips are longer than the
   * infomercial window, and so never air.
   */
  tooLongForWindowCount?: number;
  /**
   * Only in the Infomercials bucket: how many could be played but are under
   * the duration floor every program must meet. Each is also counted too short.
   */
  underDurationFloorCount?: number;
}

/** One bucket with what each member gives it, and the clips that makes. */
export interface ResolvedBucket {
  bucket: Bucket;
  members: ResolvedMember[];
  /**
   * Only on the Infomercials bucket: whether it holds a program its window
   * could ever air. Without one the channel has no infomercial window.
   */
  givesWindow?: boolean;
  /**
   * Only on the Infomercials bucket: those of `clips` its window could ever air.
   * The others stay in `clips`, because the window's shuffle passes over them itself.
   */
  clipsInWindow?: BumperClip[];
  /**
   * Each clip once, in the order of the members and what they hold. Every
   * bucket's name which way they face, though only a bumper's is used.
   */
  clips: BumperClip[];
}

export type ReplaceBucketResult =
  | { kind: "replaced" | "unchanged"; contents: BucketContents }
  | { kind: "channel_not_found" }
  /** The bucket no longer holds what the write was built from. */
  | { kind: "out_of_date" }
  | UnknownMemberResult;
