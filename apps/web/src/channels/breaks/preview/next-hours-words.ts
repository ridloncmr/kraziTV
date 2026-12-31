import { displayClockTime } from "../../../controls/formatting/display-time.js";
import { displayDuration } from "../../../controls/formatting/display-duration.js";
import type {
  PreviewBreak,
  PreviewProgram,
} from "../../../http/contracts/programming.js";

const QUARTER_HOUR_MS = 15 * 60_000;

/** Names the list of programs and their breaks. */
export const NEXT_HOURS = "Next few hours";

/**
 * What the list covers: a change never reaches the show on the air. Specials are
 * named here too, for one that runs on past the last show the server lists.
 */
export const NEXT_HOURS_INTRO =
  "The shows after what is on now, and the breaks these buckets and settings give them. Specials have no breaks, so their shows aren't listed.";

/** Marks a start that lines up with the clock. */
export const ON_THE_HALF_HOUR = "On the half hour";

/** What a show with no break reads. */
export const NO_BREAKS = "No breaks";

/**
 * Leads a show with when it starts, to the minute My Channels gives it. Only one
 * marked as on the half hour reads as that half hour, since it can start up to
 * 30 seconds before it and would read 7:59 beside the mark. Every timezone's
 * half hours are quarter hours here, so the closest one is the one it is on.
 */
export function programWords({
  startsAt,
  startsOnHalfHour,
  title,
}: PreviewProgram): string {
  const shown = startsOnHalfHour
    ? new Date(
        Math.round(Date.parse(startsAt) / QUARTER_HOUR_MS) * QUARTER_HOUR_MS,
      ).toISOString()
    : startsAt;
  return `${displayClockTime(shown)} · ${title}`;
}

/** Says when a break starts, how long it is, and whether the show is over by then. */
export function breakWords({
  startsAt,
  isAfterProgram,
  durationMs,
}: PreviewBreak): string {
  const place = isAfterProgram ? "After the show" : "Break";
  return `${place} at ${displayClockTime(startsAt)}, ${displayDuration(durationMs)} long`;
}

/** Accounts for time the preview lists no show in, which only a Special leaves. */
export function unlistedWords(startsAt: string): string {
  return `${displayClockTime(startsAt)} · A Special, or off the air. No breaks.`;
}
