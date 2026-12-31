import { describe, expect, it } from "vitest";

import { DEFAULT_BREAK_SETTINGS } from "./default-break-settings.js";
import {
  type AdTimeRequest,
  isOnHalfHour,
  planAdTime,
  planCatchUp,
} from "./ad-time.js";
import type {
  AdAmount,
  BreakSettings,
  ClockAlignment,
  UpcomingProgram,
} from "./contracts.js";

const MINUTE = 60_000;
const EIGHT = Date.UTC(2027, 0, 5, 20);
const CLOCKS: readonly ClockAlignment[] = [
  "every_couple_of_hours",
  "every_show",
  "never",
];

const show = (minutes: number): UpcomingProgram => ({
  durationMs: minutes * MINUTE,
  isMovie: false,
});
const movie = (minutes: number): UpcomingProgram => ({
  durationMs: minutes * MINUTE,
  isMovie: true,
});
const shows = (count: number, minutes = 22) =>
  Array.from({ length: count }, () => show(minutes));

// Ad minutes for the first of `programs`, starting `late` minutes after 8:00
// with `room` minutes until a reservation.
function adMinutes(
  programs: readonly UpcomingProgram[],
  settings: Partial<BreakSettings> = {},
  {
    late = 0,
    room,
    ...rest
  }: Partial<AdTimeRequest> & { late?: number; room?: number } = {},
): number {
  const startsAt = EIGHT + late * MINUTE;
  return (
    planAdTime({
      startsAt,
      timeZone: "UTC",
      settings: { ...DEFAULT_BREAK_SETTINGS, ...settings },
      programs,
      reservationStartsAt: room === undefined ? null : startsAt + room * MINUTE,
      endsBy: null,
      hasCommercialsOrFiller: true,
      ...rest,
    }) / MINUTE
  );
}

// Minutes after 8:00 at which each of `count` programs ends, searching again
// before every one as generation does.
function endsOf(
  programs: readonly UpcomingProgram[],
  count: number,
  settings: Partial<BreakSettings>,
  late = 0,
  reservation?: number,
): number[] {
  let clock = late;
  return programs.slice(0, count).map((program, index) => {
    const ads = adMinutes(programs.slice(index), settings, {
      late: clock,
      ...(reservation === undefined ? {} : { room: reservation - clock }),
    });
    clock += program.durationMs / MINUTE + ads;
    return clock;
  });
}

describe("ad time from the clock", () => {
  it("lands five 22-minute episodes at 10:00 on every couple of hours", () => {
    const ends = endsOf(shows(16), 5, {});

    expect(ends[0]).toBeCloseTo(24, 3);
    expect(ends[4]).toBeCloseTo(120, 3);
  });

  it("gives a 22-minute episode 8 minutes on every show", () => {
    expect(adMinutes(shows(9), { clockAlignment: "every_show" })).toBe(8);
  });

  it("takes the soonest program end on every show, not the gentlest rate", () => {
    // One episode reaches 8:30 at 13.6 an hour; three reach 9:30 at 10.9,
    // nearer the preferred 10.
    expect(
      adMinutes(
        [show(22), show(22), show(22)],
        {
          clockAlignment: "every_show",
        },
        { late: 3 },
      ),
    ).toBeCloseTo(5, 3);
  });

  it("puts a channel 10 minutes late back on the half hour within two episodes on every show", () => {
    const ends = endsOf(shows(12), 2, { clockAlignment: "every_show" }, 10);

    expect(ends[1]).toBeCloseTo(60, 3);
  });

  it.each([
    // 8:30 needs exactly the named ads per hour of a program this long.
    ["every_couple_of_hours", 28, 2],
    ["every_couple_of_hours", 26, 4],
    ["every_show", 21.5, 8.5],
  ] as const)("on %s airs %s minutes with %s of ads", (clock, length, ads) => {
    expect(adMinutes([show(length)], { clockAlignment: clock })).toBeCloseTo(
      ads,
      3,
    );
  });

  it.each([
    // Below the least and above the most rate: 5 or 10 minutes an hour instead.
    ["every_couple_of_hours", 60, 5],
    ["every_couple_of_hours", 24, 2],
    ["every_show", 18, 3],
  ] as const)(
    "on %s airs %s minutes at the preferred rate when nothing lands",
    (clock, length, ads) => {
      expect(adMinutes([show(length)], { clockAlignment: clock })).toBeCloseTo(
        ads,
        3,
      );
    },
  );

  it("shares a landing's ad time in proportion to length", () => {
    // Only the pair lands: 110 minutes and 10 of ads by 10:00.
    expect(adMinutes([show(66), show(44)])).toBeCloseTo(6, 3);
  });

  it("counts a program that ends within 30 seconds of the half hour as on time", () => {
    const every = { clockAlignment: "every_show" } as const;

    expect(adMinutes([show(30.4)], every)).toBe(0);
    expect(adMinutes([show(30.6)], every)).toBeCloseTo(5.1, 3);
  });

  it("looks past three hours only for the first program's own end", () => {
    // 210 minutes takes 30 of ads to reach midnight.
    expect(adMinutes([show(210), show(22)])).toBeCloseTo(30, 3);
    // Together these would reach 11:30 at 5.1 an hour, but it is too far.
    expect(adMinutes([show(37), show(156.5)])).toBeCloseTo((37 * 5) / 60, 3);
  });

  it("uses the owner's amount for shows only on never", () => {
    const amount = (adsInShows: AdAmount, clockAlignment: ClockAlignment) =>
      adMinutes(shows(9), { adsInShows, clockAlignment });

    expect(amount("light", "never")).toBeCloseTo((22 * 4) / 60, 3);
    expect(amount("normal", "never")).toBeCloseTo((22 * 10) / 60, 3);
    expect(amount("heavy", "never")).toBeCloseTo((22 * 16) / 60, 3);
    expect(amount("heavy", "every_show")).toBe(8);
  });

  it("gives no ad time to a channel with no commercials and no filler", () => {
    for (const clockAlignment of CLOCKS) {
      expect(
        adMinutes(
          [movie(85), show(22)],
          { clockAlignment },
          { hasCommercialsOrFiller: false },
        ),
      ).toBe(0);
    }
  });
});

describe("the programming timezone's half hours", () => {
  it("lands on local half hours where the offset is 45 minutes", () => {
    // 20:00 UTC is 1:45 AM in Kathmandu, so 2:00 there is 15 minutes away.
    expect(
      adMinutes(
        [show(12)],
        { clockAlignment: "every_show" },
        { timeZone: "Asia/Kathmandu" },
      ),
    ).toBeCloseTo(3, 3);
  });

  it.each([
    ["spring", Date.UTC(2027, 2, 14, 6, 30)],
    ["fall", Date.UTC(2027, 10, 7, 5, 30)],
  ])("lands on the half hour across the %s DST change", (_, startsAt) => {
    // 1:30 AM in New York, half an hour before the clocks change; the
    // landing five episodes on is two hours of real time later.
    expect(
      adMinutes(shows(9), {}, { startsAt, timeZone: "America/New_York" }),
    ).toBeCloseTo(2, 3);
  });
});

describe("ad time in movies", () => {
  it.each([
    ["light", 5],
    ["normal", (85 * 10) / 60],
    ["heavy", (85 * 16) / 60],
  ] as const)(
    "gives an 85-minute movie on %s its own amount",
    (amount, ads) => {
      for (const clockAlignment of [
        "every_couple_of_hours",
        "every_show",
      ] as const) {
        expect(
          adMinutes([movie(85), ...shows(8)], {
            clockAlignment,
            adsInMovies: amount,
          }),
        ).toBeCloseTo(ads, 3);
      }
    },
  );

  it("leaves a movie at its own amount on never", () => {
    expect(adMinutes([movie(85)], { clockAlignment: "never" })).toBeCloseTo(
      (85 * 4) / 60,
      3,
    );
  });

  it("moves a movie by no more than a quarter", () => {
    // Light is 6 minutes for 90, so 4.5 to 7.5 may reach a half hour.
    expect(adMinutes([movie(90)], {}, { late: 23 })).toBeCloseTo(7, 3);
    expect(adMinutes([movie(90)], {}, { late: 21 })).toBeCloseTo(6, 3);
  });

  it("lets the shows after a movie absorb where it ends", () => {
    const ends = endsOf([movie(85), ...shows(20)], 12, {
      adsInMovies: "normal",
    });

    expect(ends[0]).toBeCloseTo(99.167, 2);
    const offClock = ends.map((end) =>
      Math.abs(end - Math.round(end / 30) * 30),
    );
    expect(offClock[0]).toBeGreaterThan(9);
    expect(Math.min(...offClock.slice(1))).toBeCloseTo(0, 3);
  });

  it("keeps a movie's own amount out of the shows' rate", () => {
    // Reaching 10:00 takes 13 minutes of ads, but the movie gives at most 7.1
    // and the show 3.7, so the show airs at its preferred rate.
    expect(adMinutes([show(22), movie(85)])).toBeCloseTo((22 * 5) / 60, 3);
  });
});

describe("ad time before a reservation", () => {
  it.each(CLOCKS)("shrinks to what fits on %s", (clockAlignment) => {
    const settings = { clockAlignment, adsInShows: "heavy" } as const;

    expect(adMinutes(shows(9), settings, { room: 23 })).toBeCloseTo(1, 3);
    expect(adMinutes(shows(9), settings, { room: 22 })).toBe(0);
    expect(adMinutes(shows(9), settings, { room: 21 })).toBe(0);
    expect(
      adMinutes([movie(85), show(22)], settings, { room: 86 }),
    ).toBeCloseTo(1, 3);
  });

  it.each(CLOCKS)(
    "shrinks two programs' breaks so both still air on %s",
    (clockAlignment) => {
      const settings = { clockAlignment, adsInShows: "normal" } as const;
      const ends = endsOf(shows(9), 2, settings, 0, 44.4);

      expect(ends[1]).toBeCloseTo(44.4, 3);
      expect(ends[0]).toBeCloseTo(22.2, 3);
    },
  );

  it("keeps a movie from growing into the show that must follow it", () => {
    // Reaching 9:30 would take 7 minutes; the show then fits with only 6.
    const ends = endsOf(
      [movie(90), ...shows(3)],
      2,
      { clockAlignment: "every_show" },
      23,
      23 + 90 + 6 + 22,
    );

    expect(ends[1]).toBeLessThanOrEqual(141);
  });

  it("lands on a reservation over a half hour it prefers", () => {
    // 10:00 is 5.5 an hour. A reservation at 9:56 is 3.3, still allowed.
    const ends = endsOf(shows(9), 5, {}, 0, 116);

    expect(ends[0]).toBeCloseTo(23.2, 3);
    expect(ends[4]).toBeCloseTo(116, 3);
  });

  it("airs a fifth episode before a reservation rather than start on the half hour on every show", () => {
    const every = { clockAlignment: "every_show" } as const;
    const ends = endsOf(shows(9), 5, every, 0, 120);

    expect(ends[0]).toBeCloseTo(24, 3);
    expect(ends[4]).toBeCloseTo(120, 3);
  });

  it.each(CLOCKS)(
    "airs every program that fits before a reservation on %s",
    (clockAlignment) => {
      const lineups = [
        shows(9),
        shows(17, 11),
        [show(22), show(7), ...shows(8)],
        [show(22), show(22), show(11), ...shows(7)],
        [show(22), movie(85), ...shows(5)],
        [movie(90), ...shows(5)],
      ];
      for (const programs of lineups) {
        for (let room = 22; room <= 180; room += 1) {
          let length = 0;
          const misfit = programs.findIndex(
            ({ durationMs }) => (length += durationMs / MINUTE) > room,
          );
          const ends = endsOf(
            programs,
            misfit,
            { clockAlignment, adsInShows: "heavy", adsInMovies: "heavy" },
            0,
            room,
          );
          expect(ends.at(-1) ?? 0).toBeLessThanOrEqual(room + 1e-6);
        }
      }
    },
  );

  it("spreads the ad time evenly when a short program is the last that fits", () => {
    const ends = endsOf([...shows(5), show(6), ...shows(4)], 6, {}, 0, 120);

    expect(ends[0]).toBeCloseTo(22 + (4 * 22) / 116, 3);
    expect(ends[5]).toBeCloseTo(120, 3);
  });

  it("keeps a movie's own amount when the shows after it reach the reservation", () => {
    // The movie alone could end at 10:00, but the show would then fall short.
    const heavy = endsOf(
      [movie(90), show(22), show(44)],
      2,
      { adsInMovies: "heavy" },
      12,
      151,
    );
    expect(heavy[0]).toBeCloseTo(12 + 90 + 24, 3);
    expect(heavy[1]).toBeCloseTo(151, 3);

    const light = endsOf([movie(90), ...shows(4)], 2, {}, 25.5, 147.1);
    expect(light[0]).toBeCloseTo(25.5 + 90 + 6, 3);
    expect(light[1]).toBeCloseTo(147.1, 3);
  });

  it("moves a movie to fill what the shows at their limit cannot", () => {
    const ends = endsOf([movie(90), show(22), show(44)], 2, {}, 0, 122.5);

    expect(ends[0]).toBeCloseTo(122.5 - 22 - (22 * 10) / 60, 3);
    expect(ends[1]).toBeCloseTo(122.5, 3);
  });

  it("grows every program to its limit when the room is more than they can fill", () => {
    const programs = [show(22), show(22), movie(85)];
    const last = (clockAlignment: ClockAlignment) =>
      endsOf(programs, 2, { clockAlignment }, 0, 60);

    const couple = last("every_couple_of_hours");
    expect(couple[0]).toBeCloseTo(22 + 22 / 6, 3);
    expect(couple[1]).toBeCloseTo(44 + 44 / 6, 3);
    expect(last("every_show")[1]).toBeCloseTo(60, 3);
    expect(last("never")[1]).toBeCloseTo(44 + (44 * 4) / 60, 3);
  });

  it("reaches a reservation past the look-ahead only with the first program", () => {
    expect(adMinutes([show(170), show(22)], {}, { room: 185 })).toBe(15);
    expect(adMinutes([show(210)], {}, { room: 245 })).toBe(35);
    // Too far for it alone, so it lands on midnight as if nothing were ahead.
    expect(adMinutes([show(210)], {}, { room: 1000 })).toBe(30);
  });

  it("grows the last program to its limit when no rate reaches the reservation", () => {
    const last = (clockAlignment: ClockAlignment) =>
      adMinutes(
        shows(9),
        { clockAlignment, adsInShows: "light" },
        { room: 40 },
      );

    expect(last("every_couple_of_hours")).toBeCloseTo((22 * 10) / 60, 3);
    expect(last("every_show")).toBeCloseTo((22 * 25) / 60, 3);
    expect(last("never")).toBeCloseTo((22 * 4) / 60, 3);
  });

  it("ignores a reservation past the look-ahead", () => {
    expect(adMinutes(shows(9), {}, { room: 200 })).toBe(adMinutes(shows(9)));
  });

  it("never runs a program past a reservation", () => {
    for (const clockAlignment of CLOCKS) {
      for (let room = 22; room < 200; room += 0.7) {
        const programs = [show(22), movie(85), ...shows(6, 44)];
        const ads = adMinutes(
          programs,
          { clockAlignment, adsInShows: "heavy", adsInMovies: "heavy" },
          { room },
        );
        expect(ads).toBeGreaterThanOrEqual(0);
        expect(22 + ads).toBeLessThanOrEqual(room + 1e-6);
      }
    }
  });
});

describe("a movie on before and after only", () => {
  const around: Partial<BreakSettings> = {
    movieBreaks: "before_and_after_only",
  };

  it("lands on its half hour with only the ads that air after it", () => {
    // Half of an 88-minute movie's light amount is 2.93 minutes, and a quarter
    // less than that still reaches 9:30.
    expect(adMinutes([movie(87), ...shows(12)], around)).toBeCloseTo(3, 3);
    expect(adMinutes([movie(87), ...shows(12)])).toBeCloseTo(5.8, 3);
  });

  it("never counts on more than 5 minutes after it", () => {
    const heavy = { ...around, adsInMovies: "heavy" } as const;

    expect(adMinutes([movie(115), ...shows(12)], heavy)).toBeCloseTo(5, 3);
    expect(adMinutes([movie(112), ...shows(12)], heavy)).toBeCloseTo(5, 3);
  });

  it("counts what the next movie puts before itself, so that movie starts on time", () => {
    const every = { ...around, clockAlignment: "every_show" } as const;

    // 22 minutes of show and 8 of ads, whichever program they belong to.
    expect(adMinutes([show(22), movie(90), ...shows(12)], every)).toBeCloseTo(
      8,
      3,
    );
  });

  it("gives a show ahead of it that much more on never", () => {
    const never = { ...around, clockAlignment: "never" } as const;
    const alone = adMinutes(shows(12), never);

    expect(adMinutes([show(22), movie(90), ...shows(12)], never)).toBeCloseTo(
      alone + 3,
      3,
    );
  });

  it("fits both halves before a reservation", () => {
    const every = { ...around, clockAlignment: "every_show" } as const;

    expect(endsOf([show(22), movie(90)], 2, every, 0, 116).at(-1)).toBeCloseTo(
      116,
      3,
    );
  });
});

describe("the catch-up block's length", () => {
  const seconds = (past: number, timeZone = "UTC") => {
    const planned = planCatchUp(EIGHT + past * 1000, timeZone);
    return planned === null ? null : planned / 1000;
  };

  it("runs to the next half hour, up to 29 minutes", () => {
    expect(seconds(17 * 60)).toBe(13 * 60);
    expect(seconds(47 * 60)).toBe(13 * 60);
    expect(seconds(31)).toBe(29 * 60);
    expect(seconds(90)).toBe(28.5 * 60);
  });

  it("is none within 30 seconds of a half hour", () => {
    expect(
      [0, 20, 30, 29.5 * 60, 30 * 60].map((past) => seconds(past)),
    ).toEqual([null, null, null, null, null]);
  });

  it("follows the programming timezone's half hours", () => {
    // Kathmandu is 5:45 ahead, so 8:15 there is a quarter past.
    expect(seconds(0, "Asia/Kathmandu")).toBe(15 * 60);
  });
});

describe("a start on the half hour", () => {
  const isOnTime = (seconds: number, timeZone = "UTC") =>
    isOnHalfHour(EIGHT + seconds * 1000, timeZone);

  it("is within 30 seconds of it, on either side", () => {
    expect([-30, 0, 30, 29.5 * 60, 30 * 60].map((s) => isOnTime(s))).toEqual(
      Array(5).fill(true),
    );
    expect([-31, 31, 15 * 60].map((s) => isOnTime(s))).toEqual(
      Array(3).fill(false),
    );
  });

  it("goes by the programming timezone's clock", () => {
    // Kathmandu is 5:45 ahead.
    expect(isOnTime(0, "Asia/Kathmandu")).toBe(false);
    expect(isOnTime(15 * 60, "Asia/Kathmandu")).toBe(true);
  });
});
