import type { BreakScanProgress, UnmeasuredFile } from "../contracts.js";

/**
 * Whether a check for breaks last found a file not on the disk, or its media
 * root unreadable, so checks pass over it for now. It only remembers what those
 * checks learned: asking a drive that is gone could hold up the server.
 */
export function isOutOfReach(
  { mediaItemId, mediaRootId }: UnmeasuredFile,
  {
    missingIds,
    unreadableRootIds,
  }: Pick<BreakScanProgress, "missingIds" | "unreadableRootIds">,
): boolean {
  return missingIds.has(mediaItemId) || unreadableRootIds.includes(mediaRootId);
}
