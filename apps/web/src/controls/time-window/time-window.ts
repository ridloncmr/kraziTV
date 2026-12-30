/** Hours of the day in local minutes after midnight, which may run past it. The end is not included. */
export interface TimeWindow {
  startMinute: number;
  endMinute: number;
}

/** The same hours as two time inputs hold them, each empty until it is filled in. */
export interface TimeWindowDraft {
  start: string;
  end: string;
}

/** Fills the inputs from saved hours, or leaves both empty. */
export function toTimeWindowDraft(window: TimeWindow | null): TimeWindowDraft {
  return window === null
    ? { start: "", end: "" }
    : { start: toClock(window.startMinute), end: toClock(window.endMinute) };
}

/** Reads the hours out of inputs that are both filled in. */
export function toTimeWindow({ start, end }: TimeWindowDraft): TimeWindow {
  return { startMinute: toMinutes(start), endMinute: toMinutes(end) };
}

/** Local minutes after midnight from an `HH:MM` time input. */
function toMinutes(clock: string): number {
  const [hours, minutes] = clock.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

/** An `HH:MM` time input value from local minutes after midnight. */
function toClock(minutes: number): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}
