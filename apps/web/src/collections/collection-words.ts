import { displayCount } from "../controls/formatting/display-count.js";
import { AVAILABILITY_LABELS } from "../media-availability/availability-label.js";
import type {
  CollectionStatus,
  MediaCollection,
} from "../http/contracts/collections.js";

/**
 * Says what a collection can air and why the rest cannot, from the status
 * the server counted: "12 of 14 can air (1 missing, 1 too short)". Only the
 * causes present are named, so a fully airable collection reads as a plain
 * count. A file's cause uses the availability word its row shows. An empty
 * manual collection points at the picker below; an empty automatic one has
 * nothing to add, since its criterion fills it.
 */
export function canAirWords(
  status: CollectionStatus,
  maintenanceMode: MediaCollection["maintenanceMode"],
): string {
  if (status.memberCount === 0) {
    return maintenanceMode === "manual"
      ? "Nothing to air yet, add media below."
      : "Nothing to air yet.";
  }
  const counts = `${displayCount(status.schedulableCount)} of ${displayCount(status.memberCount)} can air`;
  const causes = (
    [
      [status.missingCount, AVAILABILITY_LABELS.missing.toLowerCase()],
      [
        status.couldNotReadCount,
        AVAILABILITY_LABELS.probe_failed.toLowerCase(),
      ],
      [status.tooShortCount, "too short"],
      [status.passedOverCount, "for breaks only"],
    ] as const
  )
    .filter(([count]) => count > 0)
    .map(([count, cause]) => `${displayCount(count)} ${cause}`);
  return causes.length === 0 ? counts : `${counts} (${causes.join(", ")})`;
}

/**
 * Warns that converting a collection to manual puts `count` files it holds
 * for breaks only on the air, since a manual collection's members are the
 * owner's own choice. It may hold more that cannot air, so the words never say
 * these are all of them.
 */
export function clipsWillAirWords(count: number): string {
  return count === 1
    ? "1 file for breaks only will air as a program after converting, like the rest."
    : `${displayCount(count)} files for breaks only will air as programs after converting, like the rest.`;
}

/**
 * Counts a collection's missing members as not airing, in words, so the
 * warning on its card never relies on color.
 */
export function missingWords(count: number): string {
  return count === 1
    ? "1 missing — won't air until its file returns"
    : `${displayCount(count)} missing — won't air until their files return`;
}

/**
 * Counts a collection's members as its card, the editor's save bar, and
 * Discover collections say it, "1 item" or "1,284 items", with the same
 * thousands separators as the member list's "Members (1,284)".
 */
export function itemCountWords(count: number): string {
  return `${displayCount(count)} ${count === 1 ? "item" : "items"}`;
}
