import { appliesAt } from "../../calendar/applicability.js";
import type { BucketClip } from "../contracts.js";

/**
 * Returns whether each clip may air at an instant, by its local hours in the
 * programming timezone. A clip two bucket members hold may air in either
 * one's hours. The answer for each window is kept, because a bucket can hold
 * thousands of clips sharing a few windows and reading local time is slow.
 */
export function clipsAllowedAt(
  instant: number,
  timeZone: string,
): (clip: Pick<BucketClip, "hours">) => boolean {
  const open = new Map<string, boolean>();
  return ({ hours }) =>
    hours === null ||
    hours.some((window) => {
      const key = `${window.startMinute}-${window.endMinute}`;
      const isOpen =
        open.get(key) ??
        appliesAt(
          { dates: { kind: "any" }, weekdays: null, window },
          instant,
          timeZone,
        );
      open.set(key, isOpen);
      return isOpen;
    });
}
