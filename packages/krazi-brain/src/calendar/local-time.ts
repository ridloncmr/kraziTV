import type { LocalTime } from "./contracts.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

// One formatter per timezone; building one is far slower than using it.
const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * Returns the numeric wall-clock formatter for a timezone. Latin digits and
 * a 23-hour cycle keep every field a plain integer on every runtime.
 */
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US-u-nu-latn", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

// Offsets already read at the start of UTC hours, by timezone. Generation asks
// for the same few days' offsets thousands of times a run, and reading each from
// a formatter took up to half its time. A year adds under 9,000 to a timezone.
const offsetsByHour = new Map<string, Map<number, number>>();

/** Reads the offset at the start of a UTC hour, from the formatter only once. */
function offsetAtHour(hour: number, timeZone: string): number {
  let offsets = offsetsByHour.get(timeZone);
  if (offsets === undefined) {
    offsets = new Map();
    offsetsByHour.set(timeZone, offsets);
  }
  let offset = offsets.get(hour);
  if (offset === undefined) {
    offset = readOffset(hour, timeZone);
    offsets.set(hour, offset);
  }
  return offset;
}

/**
 * Reads the offset at the start of a minute: the local wall-clock fields as
 * the UTC milliseconds of that same reading, less the instant.
 */
function readOffset(minute: number, timeZone: string): number {
  const fields: Record<string, number> = {};
  for (const part of formatterFor(timeZone).formatToParts(minute)) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  return (
    Date.UTC(
      fields.year ?? 0,
      (fields.month ?? 1) - 1,
      fields.day ?? 1,
      fields.hour ?? 0,
      fields.minute ?? 0,
    ) - minute
  );
}

/**
 * Converts a UTC instant to the timezone's local date, weekday, and minute
 * of the day. The one conversion calendar rules use, so DST behaves the
 * same everywhere: a repeated local time maps from both of its instants,
 * and a skipped one from none.
 */
export function toLocalTime(instant: number, timeZone: string): LocalTime {
  const wall = instant + offsetAt(instant, timeZone);
  return {
    ...readDay(Math.floor(wall / DAY_MS)),
    minute: Math.floor((wall % DAY_MS) / MINUTE_MS),
  };
}

// The last day read. Generation asks about the same day thousands of times
// before it moves on, and writing out its date took much of its time.
let lastDay = { number: NaN, date: "", weekday: 0 };

/** Reads the date and weekday of a day counted from 1970. */
function readDay(number: number): Pick<LocalTime, "date" | "weekday"> {
  if (lastDay.number !== number) {
    const day = new Date(number * DAY_MS);
    lastDay = {
      number,
      date: day.toISOString().slice(0, 10),
      weekday: day.getUTCDay(),
    };
  }
  const { date, weekday } = lastDay;
  return { date, weekday };
}

/**
 * The timezone's offset from UTC in milliseconds at an instant, from the
 * instant's minute so seconds never count as offset. An hour that starts and
 * ends at one offset has it throughout; one the clocks change in is read to the
 * minute, because some timezones change them part way through.
 */
export function offsetAt(instant: number, timeZone: string): number {
  const hour = Math.floor(instant / HOUR_MS) * HOUR_MS;
  const offset = offsetAtHour(hour, timeZone);
  return offset === offsetAtHour(hour + HOUR_MS, timeZone)
    ? offset
    : readOffset(Math.floor(instant / MINUTE_MS) * MINUTE_MS, timeZone);
}

/** The `YYYY-MM-DD` calendar date before `date`. */
export function previousDate(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) - DAY_MS)
    .toISOString()
    .slice(0, 10);
}
