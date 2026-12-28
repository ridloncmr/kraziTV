import { previousDate, toLocalTime } from "@krazitv/krazi-brain";

import { resumeTime } from "./resume-message.js";

const EVENING_STARTS_MINUTE = 18 * 60;
const NIGHT_ENDS_MINUTE = 5 * 60;

// Indexed by LocalTime.weekday, where 0 is Sunday.
const WEEKDAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/**
 * Words when the show a promo advertises airs, such as "Tonight at 8:00", in
 * the programming timezone (breaks and branding spec 0007). Worded for the
 * instant the promo itself starts, because one chosen before midnight can air
 * after it. With no advertised start it claims no time.
 */
export function promoWhen({
  promoStartsAt,
  advertisedStartsAt,
  isNext,
  timeZone,
}: {
  promoStartsAt: number;
  advertisedStartsAt: number | null;
  isNext: boolean;
  timeZone: string;
}): string {
  if (advertisedStartsAt === null) return "Only on kraziTV";
  if (isNext) return "Next";

  const promo = toLocalTime(promoStartsAt, timeZone);
  const airing = toLocalTime(advertisedStartsAt, timeZone);
  const time = resumeTime(advertisedStartsAt, timeZone);
  const isToday = airing.date === promo.date;
  const isTomorrow = previousDate(airing.date) === promo.date;

  // A promo airing before 5 AM is still in last night, so its "tonight" ends
  // this morning, not the next one.
  const nightEndsToday = promo.minute < NIGHT_ENDS_MINUTE;
  const isTonight =
    (isToday && airing.minute >= EVENING_STARTS_MINUTE) ||
    (airing.minute < NIGHT_ENDS_MINUTE &&
      (nightEndsToday ? isToday : isTomorrow));

  if (isTonight) return `Tonight at ${time.replace(/ [AP]M$/, "")}`;
  if (isToday) return `Today at ${time}`;
  if (isTomorrow) return `Tomorrow at ${time}`;
  return `${WEEKDAYS[airing.weekday]} at ${time}`;
}
