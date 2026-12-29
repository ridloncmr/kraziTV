import type {
  BucketMember,
  BucketWrite,
  ChannelBucket,
} from "../../../http/contracts/channel-buckets.js";

/**
 * Builds the write that makes a bucket hold exactly `members`. It carries the
 * fingerprint of the list it was made from, and only what the server accepts:
 * it refuses a member sent back as it was listed, with its name and counts.
 */
export function toBucketWrite(
  { fingerprint }: ChannelBucket,
  members: readonly BucketMember[],
): BucketWrite {
  return {
    fingerprint,
    members: members.map(({ source, hours }) => ({ source, hours })),
  };
}
