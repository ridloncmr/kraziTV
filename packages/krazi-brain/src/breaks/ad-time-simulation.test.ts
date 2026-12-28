// CLOCK-003's check on searching again before every program: seeded weeks of
// the function alone, with every break length possible. The spec's own
// figures came from the owner's library and cannot be reproduced here.
import { describe, expect, it } from "vitest";

import { hash32 } from "../schedule/seeded-hash.js";
import { planAdTime } from "./ad-time.js";
import type { UpcomingProgram } from "./contracts.js";

const MINUTE = 60_000;
const HALF_HOUR = 30 * MINUTE;
const START = Date.UTC(2027, 0, 5);
const RUNS = 300;
const MEASURED = 40;

/** A reproducible whole number of milliseconds between two minute values. */
function draw(key: string, minMinutes: number, maxMinutes: number): number {
  const width = (maxMinutes - minMinutes) * MINUTE;
  return minMinutes * MINUTE + (hash32(key) % (width + 1));
}

/** Runs of three 22- or 44-minute episodes, each run followed by a movie. */
function lineup(run: number, count: number): UpcomingProgram[] {
  return Array.from({ length: count }, (_, index) => {
    if (index % 4 === 3) {
      return {
        durationMs: draw(`movie:${run}:${index}`, 85, 130),
        isMovie: true,
      };
    }
    const series = hash32(`series:${run}:${Math.floor(index / 4)}`) % 2;
    const base = series === 0 ? 22 : 44;
    return {
      durationMs: draw(`episode:${run}:${index}`, base - 3, base + 3),
      isMovie: false,
    };
  });
}

/** Airs one seeded lineup from `lateMs` past the hour. */
function simulate(run: number, lateMs: number) {
  const programs = lineup(run, MEASURED + 12);
  let clock = START + lateMs;
  let ads = 0;
  let media = 0;
  let onTimeAfter: number | null = null;
  for (let index = 0; index < MEASURED; index += 1) {
    const program = programs[index];
    if (program === undefined) break;
    const adTime = planAdTime({
      startsAt: clock,
      timeZone: "UTC",
      settings: {
        clockAlignment: "every_couple_of_hours",
        commercialsAir: "during_and_between_shows",
        adsInShows: "light",
        adsInMovies: "light",
        movieBreaks: "throughout",
        longestBreakMinutes: 3,
      },
      programs: programs.slice(index, index + 12),
      reservationStartsAt: null,
      hasCommercialsOrFiller: true,
    });
    ads += adTime;
    media += program.durationMs;
    clock += program.durationMs + adTime;
    const past = clock % HALF_HOUR;
    if (Math.min(past, HALF_HOUR - past) <= 30_000) {
      onTimeAfter ??= clock - START - lateMs;
    }
  }
  return { ads, media, onTimeAfter: onTimeAfter ?? Infinity };
}

describe("every couple of hours, simulated", () => {
  const runs = Array.from({ length: RUNS }, (_, run) =>
    simulate(run, draw(`late:${run}`, 1, 29)),
  );
  const total = (key: "ads" | "media") =>
    runs.reduce((sum, run) => sum + run[key], 0);
  const waits = runs.map((run) => run.onTimeAfter).sort((a, b) => a - b);
  const waitHours = (share: number) =>
    (waits[Math.ceil(RUNS * share) - 1] ?? Infinity) / (60 * MINUTE);

  it("averages 4 to 7 minutes of ads per hour of programs", () => {
    const rate = (total("ads") / total("media")) * 60;

    expect(rate).toBeGreaterThanOrEqual(4);
    expect(rate).toBeLessThanOrEqual(7);
  });

  it("brings half of late channels back on time within 3.5 hours", () => {
    expect(waitHours(0.5)).toBeLessThanOrEqual(3.5);
  });
});
