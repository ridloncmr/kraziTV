import { displayDuration } from "../../controls/formatting/display-duration.js";

/**
 * Writes an instant inside a file as `12:34` or `1:02:34`, with a tenth of a
 * second only where there is one: a fade can be half a second long, so a whole
 * second would not say where a break is.
 */
export function breakTime(ms: number): string {
  const tenths = Math.round(ms / 100);
  const whole = displayDuration(Math.floor(tenths / 10) * 1_000);
  return tenths % 10 === 0 ? whole : `${whole}.${tenths % 10}`;
}

/**
 * Reads a time the owner typed as `breakTime` writes one, in milliseconds, or
 * undefined when it is not one. A number alone is refused, since it could mean
 * seconds or minutes.
 */
export function parseBreakTime(text: string): number | undefined {
  const match = /^(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(
    text.trim(),
  );
  if (!match) return undefined;
  const [, hours, minutes, seconds, fraction] = match;
  if (hours !== undefined && Number(minutes) > 59) return undefined;
  return (
    Number(hours ?? 0) * 3_600_000 +
    Number(minutes) * 60_000 +
    Number(seconds) * 1_000 +
    Number((fraction ?? "").padEnd(3, "0"))
  );
}
