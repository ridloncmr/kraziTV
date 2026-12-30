import { useState } from "react";
import type {
  BucketMember,
  BucketWrite,
  ChannelBucket,
} from "../../../http/contracts/channel-buckets.js";
import { useMutation } from "../../../http/resources/use-resource.js";

/**
 * Replaces what one bucket holds. A write carries the fingerprint of the list
 * it was made from, so every one, whatever came of it, is followed by `changed`
 * reading the list again. `pending` ends in the same render that starts that
 * read: a moment between the two would offer a second write from the old
 * list, which the server refuses as changed somewhere else.
 */
export function useBucketWrite(
  /** Where the bucket is saved. */
  path: string,
  { fingerprint }: ChannelBucket,
  changed: () => void,
) {
  const { run, error, clearError } = useMutation();
  const [pending, setPending] = useState(false);
  /** Saves exactly `members`, and calls `onSaved` only once the server has. */
  async function write(
    members: readonly BucketMember[],
    onSaved?: () => void,
  ): Promise<void> {
    setPending(true);
    const body: BucketWrite = {
      fingerprint,
      // The server refuses a member sent back as it was listed, with its name and counts.
      members: members.map(({ source, hours }) => ({ source, hours })),
    };
    let saved = false;
    await run(path, "PUT", body, () => {
      saved = true;
    });
    if (saved) onSaved?.();
    changed();
    setPending(false);
  }
  return { write, pending, error, clearError };
}
