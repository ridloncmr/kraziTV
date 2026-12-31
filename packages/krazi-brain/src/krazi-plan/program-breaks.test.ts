// CLOCK-006: programs come out of generation timed with their breaks.
import { describe, expect, it } from "vitest";

import { MOST_BREAKS_HELD_BACK } from "../breaks/clips/bumpers-for.js";
import { CLIPS_START } from "../breaks/clips/fill-break.js";
import { SHUFFLE_START } from "../breaks/clips/shuffle-cycle.js";
import type {
  BreakInputs,
  BreakPoint,
  BreakSettings,
  ChannelBuckets,
} from "../breaks/contracts.js";
import { programEndsAt } from "../breaks/entry-breaks.js";
import type { GeneratedScheduleEntry } from "../schedule/contracts.js";
import { hash32 } from "../schedule/seeded-hash.js";
import { DEFAULT_BREAK_SETTINGS } from "../breaks/default-break-settings.js";
import {
  bucketClips,
  bumperClips,
  EMPTY_BUCKETS,
} from "../testing/channel-buckets.js";
import {
  collectionAssignment,
  generatedProgramming,
  generateInChunks,
  itemAssignment,
  programmingRule,
  sequentialBlockIds,
} from "../testing/programming-assignments.js";
import {
  collectionReservation,
  itemsReservation,
} from "../testing/reservations.js";
import { HELD_PROMO } from "../testing/playout-entries.js";
import { numberedMedia, scheduleMedia } from "../testing/schedule-media.js";
import {
  generateProgramming,
  type GenerateProgrammingOptions,
  programmingSteps,
} from "./generate-programming.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const EIGHT = Date.UTC(2027, 0, 5, 20);
const at = (minutes: number) => EIGHT + minutes * MINUTE;
const minutesPast = (instant: number) => (instant - EIGHT) / MINUTE;

const FULL: ChannelBuckets = {
  commercials: [
    ...bucketClips("ad", 40),
    ...bucketClips("short-ad", 20, 15),
    ...bucketClips("night-ad", 5, 30, [
      { startMinute: 22 * 60, endMinute: 4 * 60 },
    ]),
  ],
  filler: bucketClips("cartoon", 6, 200),
  promos: bucketClips("promo", 5, 15),
  bumpers: [...bumperClips("out", 3, "out"), ...bumperClips("in", 3, "in")],
  stationIds: bucketClips("id", 3, 10),
};
const ADS: ChannelBuckets = {
  ...EMPTY_BUCKETS,
  commercials: bucketClips("ad", 40, 15),
};

type BreakOverrides = Partial<Omit<BreakInputs, "settings">> & {
  settings?: Partial<BreakSettings>;
};

function breakInputs({
  settings = {},
  ...overrides
}: BreakOverrides = {}): BreakInputs {
  return {
    settings: { ...DEFAULT_BREAK_SETTINGS, ...settings },
    buckets: ADS,
    progress: CLIPS_START,
    previousProgramEndsAt: null,
    breakPoints: new Map(),
    movieIds: new Set(),
    ...overrides,
  };
}

const episodes = (minutes: number, count = 6, prefix = "e") =>
  collectionAssignment(
    `show-${prefix}`,
    `c-${prefix}`,
    numberedMedia(prefix, count, minutes),
  );

function options(
  overrides: Partial<GenerateProgrammingOptions> = {},
): GenerateProgrammingOptions {
  return {
    channelSeed: 0x5d4886b3,
    programmingSeed: 0x1234abcd,
    rebuildCount: 0,
    marathons: { chancePercent: 0, minOrdinaryRounds: 2 },
    assignments: [episodes(22)],
    rules: [],
    reservations: [],
    timeZone: "UTC",
    latestTurn: undefined,
    progress: [],
    startsAt: EIGHT,
    through: at(12 * 60),
    nextSequenceNumber: 0,
    maxEntries: 500,
    createBlockId: sequentialBlockIds(),
    breaks: breakInputs(),
    ...overrides,
  };
}

const generate = (overrides: Partial<GenerateProgrammingOptions> = {}) =>
  generatedProgramming(generateProgramming(options(overrides)));

/** Trusted points every few minutes in each of `ids`. */
const pointsIn = (ids: readonly string[], minutes: readonly number[]) =>
  new Map<string, readonly BreakPoint[]>(
    ids.map((id) => [
      id,
      minutes.map((minute) => ({
        offsetMs: minute * MINUTE,
        evidence: "black_or_silence" as const,
      })),
    ]),
  );

const breaksMs = ({ endsAt, startsAt, durationMs }: GeneratedScheduleEntry) =>
  endsAt - startsAt - durationMs;
/** The media each break airs, which a held spot has none of. */
const clipIds = (entries: readonly GeneratedScheduleEntry[]) =>
  entries.map(({ breaks = [] }) =>
    breaks.map(({ clips }) =>
      clips.flatMap(({ mediaItemId }) => mediaItemId ?? []),
    ),
  );

/** A lineup with everything that decides what airs next, and full buckets. */
const busy: Partial<GenerateProgrammingOptions> = {
  through: at(30 * 60),
  timeZone: "America/Chicago",
  marathons: { chancePercent: 50, minOrdinaryRounds: 1 },
  assignments: [
    {
      ...episodes(22, 7, "a"),
      ordinary: { kind: "airtime", minutes: 60 },
      marathon: { kind: "airtime", minutes: 180 },
    },
    { ...episodes(43, 5, "b"), playbackMode: "random" },
    itemAssignment("film", scheduleMedia("film", { durationMs: 95 * MINUTE })),
    { ...episodes(11, 9, "late"), participation: "rule_only" },
  ],
  rules: [
    programmingRule("night", ["show-late"], {
      behavior: "feature",
      conditions: { window: { startMinute: 23 * 60, endMinute: 2 * 60 } },
    }),
  ],
  reservations: [
    itemsReservation("special", at(5 * 60), at(6 * 60), [
      scheduleMedia("special-1", { durationMs: 25 * MINUTE }),
      scheduleMedia("special-2", { durationMs: 25 * MINUTE }),
    ]),
    collectionReservation(
      "block",
      at(14 * 60),
      at(16 * 60),
      "c-a",
      numberedMedia("a", 7, 22),
    ),
    // Nothing fits, so it ends a turn and leaves no block behind.
    itemsReservation("dark", at(20 * 60), at(20 * 60 + 10), [
      scheduleMedia("too-long", { durationMs: 25 * MINUTE }),
    ]),
  ],
  breaks: breakInputs({
    buckets: FULL,
    movieIds: new Set(["film"]),
    settings: { movieBreaks: "before_and_after_only" },
    breakPoints: pointsIn(["a1", "a3", "b2", "late4"], [6, 7.5, 14, 30]),
  }),
};

describe("generation with breaks: timing", () => {
  it("ends five 22-minute episodes at 10:00 on every couple of hours", () => {
    const { entries } = generate();

    expect(minutesPast(entries[4]?.endsAt ?? 0)).toBeCloseTo(120, 0);
    expect(entries[4]?.mediaItemId).toBe("e5");
  });

  it("gives an episode on every show two breaks inside and one after", () => {
    const { entries } = generate({
      breaks: breakInputs({
        settings: { clockAlignment: "every_show" },
        breakPoints: pointsIn(["e1"], [7, 15]),
      }),
    });

    expect(entries[0]?.breaks?.map(({ offsetMs }) => offsetMs)).toEqual([
      7 * MINUTE,
      15 * MINUTE,
      null,
    ]);
    expect(minutesPast(entries[0]?.endsAt ?? 0)).toBeCloseTo(30, 0);
    // Not checked yet, so it plays whole.
    expect(entries[1]?.breaks?.map(({ offsetMs }) => offsetMs)).toEqual([null]);
  });

  it("leaves no gap, keeps the media's length, and lasts as long as its clips", () => {
    const { entries } = generate({ ...busy, reservations: [] });

    for (const [index, entry] of entries.entries()) {
      const clips = (entry.breaks ?? []).flatMap((aired) => aired.clips);
      expect(breaksMs(entry)).toBe(
        clips.reduce((sum, { durationMs }) => sum + durationMs, 0),
      );
      const next = entries[index + 1];
      if (next !== undefined) expect(next.startsAt).toBe(entry.endsAt);
    }
  });

  it("never ends an entry before its media, and ends one with no breaks exactly with it", () => {
    const { entries } = generate(busy);
    const withoutBreaks = entries.filter(({ breaks }) => breaks === undefined);

    expect(entries.every((entry) => breaksMs(entry) >= 0)).toBe(true);
    expect(withoutBreaks.length).toBeGreaterThan(0);
    expect(withoutBreaks.every((entry) => breaksMs(entry) === 0)).toBe(true);
  });

  it("counts only the shows' own lengths toward an airtime turn", () => {
    const { entries, blocks } = generate({
      assignments: [
        {
          ...episodes(30, 6, "a"),
          ordinary: { kind: "airtime", minutes: 60 },
        },
        { ...episodes(30, 6, "b"), ordinary: { kind: "airtime", minutes: 60 } },
      ],
    });

    expect(entries.every((entry) => breaksMs(entry) > 0)).toBe(true);
    for (const block of blocks.slice(0, -1)) {
      expect(
        entries.filter(
          ({ programmingBlockId }) => programmingBlockId === block.id,
        ),
      ).toHaveLength(2);
    }
  });

  it("airs the same programs, in the same order, as without breaks", () => {
    const shape = (list: readonly GeneratedScheduleEntry[]) =>
      list.map(({ mediaItemId, playbackIndex }) => [
        mediaItemId,
        playbackIndex,
      ]);
    const { rules: _, reservations: __, ...lineup } = busy;
    const plain = generate({ ...lineup, breaks: undefined });
    const withBreaks = generate(lineup);

    expect(shape(withBreaks.entries)).toEqual(
      shape(plain.entries.slice(0, withBreaks.entries.length)),
    );
  });

  it("draws block IDs for real blocks only", () => {
    const { blocks } = generate();

    expect(blocks.map(({ id }) => id)).toEqual(
      blocks.map((_, index) => `block-${index + 1}`),
    );
  });
});

describe("generation with breaks: movies on before and after only", () => {
  const films = (minutes: number) =>
    itemAssignment(
      "film",
      scheduleMedia("film", { durationMs: minutes * MINUTE }),
    );

  it("starts and ends a movie on its half hours, with half its ads after the show before it", () => {
    const { entries } = generate({
      assignments: [
        { ...episodes(24), ordinary: { kind: "programs", count: 1 } },
        { ...films(87), ordinary: { kind: "programs", count: 1 } },
      ],
      through: at(20 * 60),
      breaks: breakInputs({
        settings: {
          clockAlignment: "every_show",
          movieBreaks: "before_and_after_only",
        },
        movieIds: new Set(["film"]),
        breakPoints: pointsIn(
          numberedMedia("e", 6, 24).map(({ id }) => id),
          [12],
        ),
      }),
    });
    const late = (instant: number) => {
      const past = minutesPast(instant) % 30;
      return Math.min(past, 30 - past);
    };
    const filmsAired = entries.filter(
      ({ mediaItemId }, index) => mediaItemId === "film" && index > 1,
    );

    expect(filmsAired.length).toBeGreaterThan(3);
    for (const film of filmsAired) {
      expect(late(film.startsAt)).toBeLessThanOrEqual(0.5);
      expect(late(film.endsAt)).toBeLessThanOrEqual(0.5);
      expect(film.breaks).toHaveLength(1);
    }
  });
});

describe("generation with breaks: before a reservation", () => {
  const special = (minutes: number) =>
    itemsReservation("special", at(minutes), at(minutes + 60), [
      scheduleMedia("s1", { durationMs: 25 * MINUTE }),
      scheduleMedia("s2", { durationMs: 25 * MINUTE }),
    ]);
  const before = (
    entries: readonly GeneratedScheduleEntry[],
    minutes: number,
  ) => entries.filter(({ startsAt }) => startsAt < at(minutes));

  it.each([
    { minutes: 22, most: 0 },
    { minutes: 23, most: 1 },
    { minutes: 45, most: 1 },
  ])(
    "airs every show that fits in $minutes minutes, with at most $most of ads",
    ({ minutes, most }) => {
      const { entries } = generate({ reservations: [special(minutes)] });
      const aired = before(entries, minutes);

      expect(aired).toHaveLength(Math.floor(minutes / 22));
      expect(aired.at(-1)?.endsAt).toBeLessThanOrEqual(at(minutes));
      expect(
        aired.reduce((sum, entry) => sum + breaksMs(entry), 0),
      ).toBeLessThanOrEqual(most * MINUTE);
      expect(
        entries.find(({ mediaItemId }) => mediaItemId === "s1")?.startsAt,
      ).toBe(at(minutes));
    },
  );

  it.each(["every_couple_of_hours", "every_show", "never"] as const)(
    "never pushes a program out within three hours, on %s",
    (clockAlignment) => {
      for (let run = 0; run < 60; run += 1) {
        const draw = (key: string, most: number) =>
          hash32(`${clockAlignment}:${run}:${key}`) % most;
        const minutes = 20 + draw("room", 161);
        const lineup = {
          assignments: [
            episodes(11 + draw("a", 40), 4, "a"),
            episodes(9 + draw("b", 90), 4, "b"),
          ],
          reservations: [special(minutes)],
          through: at(minutes),
        };
        const plain = generate({ ...lineup, breaks: undefined });
        const { entries } = generate({
          ...lineup,
          breaks: breakInputs({
            buckets: FULL,
            movieIds: new Set(["b1", "b3"]),
            settings: {
              clockAlignment,
              adsInShows: "heavy",
              adsInMovies: "heavy",
              movieBreaks:
                run % 2 === 0 ? "throughout" : "before_and_after_only",
            },
            breakPoints: pointsIn(["a1", "a2", "b1"], [4, 9]),
          }),
        });

        expect(before(entries, minutes).map((e) => e.mediaItemId)).toEqual(
          before(plain.entries, minutes).map((e) => e.mediaItemId),
        );
        expect(
          before(entries, minutes).at(-1)?.endsAt ?? 0,
        ).toBeLessThanOrEqual(at(minutes));
      }
    },
  );

  it.each(["every_couple_of_hours", "every_show", "never"] as const)(
    "airs a show that fits before a rule and a Special take over, on %s",
    (clockAlignment) => {
      const lineup = {
        assignments: [
          episodes(22),
          {
            ...itemAssignment(
              "film",
              scheduleMedia("film", { durationMs: 95 * MINUTE }),
            ),
            participation: "rule_only" as const,
          },
        ],
        rules: [
          // It takes over at 9:30, but its film cannot end by 10:00.
          programmingRule("movies", ["film"], {
            behavior: "feature",
            conditions: {
              window: { startMinute: 21 * 60 + 30, endMinute: 23 * 60 },
            },
          }),
          // One with no shows changes nothing, so it holds no breaks back.
          programmingRule("empty", [], {
            conditions: {
              window: { startMinute: 21 * 60 + 7, endMinute: 21 * 60 + 8 },
            },
          }),
        ],
        reservations: [special(120)],
        through: at(120),
      };
      const { entries } = generate({
        ...lineup,
        breaks: breakInputs({ settings: { clockAlignment } }),
      });
      const aired = before(entries, 120);

      expect(aired).toHaveLength(5);
      // The fifth may start two minutes later than it would without ads.
      const adsBeforeFifth = aired
        .slice(0, 4)
        .reduce((sum, entry) => sum + breaksMs(entry), 0);
      expect(adsBeforeFifth).toBeGreaterThan(MINUTE);
      expect(adsBeforeFifth).toBeLessThan(2 * MINUTE);
    },
  );

  it("never pushes a program out when rules start and stop before a reservation", () => {
    for (let run = 0; run < 150; run += 1) {
      const draw = (key: string, most: number) =>
        hash32(`rules:${run}:${key}`) % most;
      const minutes = 20 + draw("room", 161);
      const window = (key: string) => {
        const startMinute = 20 * 60 + draw(`${key}-start`, 180) - 20;
        return {
          startMinute,
          endMinute: startMinute + 10 + draw(`${key}-length`, 90),
        };
      };
      const lineup = {
        assignments: [
          episodes(11 + draw("a", 30), 4, "a"),
          episodes(9 + draw("b", 60), 4, "b"),
          {
            ...episodes(8 + draw("c", 90), 4, "c"),
            participation: "rule_only" as const,
          },
          {
            ...episodes(8 + draw("d", 30), 4, "d"),
            participation: "rule_only" as const,
          },
        ],
        rules: [
          programmingRule("feature", ["show-c"], {
            behavior: "feature",
            conditions: { window: window("feature") },
          }),
          programmingRule("join", ["show-d"], {
            behavior: "join",
            conditions: { window: window("join") },
          }),
        ],
        reservations: [special(minutes)],
        through: at(minutes),
      };
      const names = (breaks: BreakInputs | undefined) =>
        before(generate({ ...lineup, breaks }).entries, minutes).map(
          ({ mediaItemId }) => mediaItemId,
        );
      const plain = names(undefined);
      const withBreaks = names(
        breakInputs({
          buckets: run % 3 === 0 ? { ...FULL, commercials: [] } : FULL,
          movieIds: new Set(["b1", "b3"]),
          settings: {
            clockAlignment: run % 2 === 0 ? "every_show" : "never",
            adsInShows: "heavy",
          },
          breakPoints: pointsIn(["a1", "a2", "b1"], [4, 9]),
        }),
      );

      // Ads can carry the end of the last into other rules, with room for more.
      expect(withBreaks.slice(0, plain.length)).toEqual(plain);
    }
  });

  // Ads would fill the three hours before the last show that fits is reached.
  it.each([
    { length: 22, minutes: 176 },
    { length: 11, minutes: 154 },
  ])(
    "looks ahead over three hours of $length-minute shows, not of schedule",
    ({ length, minutes }) => {
      const { entries } = generate({
        assignments: [episodes(length)],
        reservations: [special(minutes)],
        breaks: breakInputs({
          settings: { clockAlignment: "never", adsInShows: "heavy" },
        }),
      });

      expect(before(entries, minutes)).toHaveLength(minutes / length);
    },
  );

  it("gives a reservation's own programs no breaks, and keeps the clips' place", () => {
    const { entries } = generate({ reservations: [special(60)] });
    const index = entries.findIndex(({ mediaItemId }) => mediaItemId === "s1");
    const reserved = entries.slice(index, index + 2);

    expect(reserved.map(({ mediaItemId }) => mediaItemId)).toEqual([
      "s1",
      "s2",
    ]);
    for (const entry of reserved) {
      expect(entry).not.toHaveProperty("breaks");
      expect(entry.endsAt).toBe(entry.startsAt + entry.durationMs);
      expect(entry.clipProgress).toEqual(entries[index - 1]?.clipProgress);
    }
  });
});

describe("generation with breaks: clips", () => {
  it("airs every ad before one repeats, across programs", () => {
    const { entries } = generate();
    const aired = clipIds(entries).flat(2);

    expect(new Set(aired.slice(0, 40)).size).toBe(40);
  });

  it("checks a clip's hours when its break really starts, earlier breaks counted", () => {
    const quarterPast = 20 * 60 + 16;
    const { entries } = generate({
      breaks: breakInputs({
        buckets: {
          ...EMPTY_BUCKETS,
          commercials: [
            ...bucketClips("early", 20, 30, [
              { startMinute: 4 * 60, endMinute: quarterPast },
            ]),
            ...bucketClips("late", 20, 30, [
              { startMinute: quarterPast, endMinute: 4 * 60 },
            ]),
          ],
        },
        settings: { clockAlignment: "every_show" },
        breakPoints: pointsIn(["e1"], [7, 15]),
      }),
    });

    // The break 15 minutes in starts at 8:17:40, after the one at 8:07.
    const [atSeven, atFifteen] = clipIds(entries)[0] ?? [];
    expect(atSeven?.every((id) => id.startsWith("early"))).toBe(true);
    expect(atFifteen?.every((id) => id.startsWith("late"))).toBe(true);
  });

  it("carries on each entry the progress it left, and returns the last", () => {
    const first = generate({ maxEntries: 4 });
    const progress = first.entries.at(-1)?.clipProgress;

    expect(progress?.lastBreakMediaItemIds).toEqual(
      clipIds(first.entries).at(-1)?.at(-1),
    );
    expect(first.clipProgress).toEqual(progress);
  });

  it("keeps earlier progress through a time with every bucket empty", () => {
    const { clipProgress: progress = CLIPS_START } = generate({
      maxEntries: 4,
    });
    const { entries } = generate({
      breaks: breakInputs({ buckets: EMPTY_BUCKETS, progress }),
    });

    for (const entry of entries) {
      expect(entry.clipProgress).toEqual(progress);
      expect(entry).not.toHaveProperty("breaks");
    }
  });

  it("keeps the shuffles once every bucket is emptied after a break with only a spot", () => {
    const progress = {
      lastBreakMediaItemIds: [],
      shuffles: { promo: { ...SHUFFLE_START, placeMediaItemId: "promo-1" } },
    };
    const { entries } = generate({
      breaks: breakInputs({ buckets: EMPTY_BUCKETS, progress }),
    });

    expect(entries.at(-1)?.clipProgress).toEqual(progress);
  });

  it("airs one promo between shows, and never lines up, with only promos", () => {
    const { entries } = generate({
      breaks: breakInputs({
        buckets: { ...EMPTY_BUCKETS, promos: FULL.promos },
        settings: { clockAlignment: "every_show" },
        breakPoints: pointsIn(["e1", "e2"], [7, 15]),
      }),
    });

    for (const entry of entries) {
      expect(entry.breaks?.map(({ offsetMs }) => offsetMs)).toEqual([null]);
      expect(breaksMs(entry)).toBe(15_000);
    }
  });

  it.each([
    { name: "many ads", buckets: ADS },
    { name: "one ad", buckets: { commercials: bucketClips("ad", 1) } },
    { name: "three ads", buckets: { commercials: bucketClips("ad", 3) } },
    { name: "only filler", buckets: { filler: bucketClips("toon", 9, 200) } },
  ])("airs at most one station ID for each hour with $name", ({ buckets }) => {
    const { entries } = generate({
      through: at(24 * 60),
      assignments: [episodes(22, 6, "a"), episodes(43, 6, "b")],
      breaks: breakInputs({
        settings: { clockAlignment: "every_show" },
        buckets: {
          ...EMPTY_BUCKETS,
          ...buckets,
          stationIds: FULL.stationIds,
        },
        breakPoints: pointsIn(["a1", "a4", "b2"], [7, 15]),
      }),
    });
    const hours = entries
      .filter(({ breaks = [] }) =>
        breaks.some(({ clips }) =>
          clips.some(({ kind }) => kind === "station_id"),
        ),
      )
      .map((entry) => Math.round((programEndsAt(entry) - EIGHT) / HOUR));

    expect(new Set(hours).size).toBe(hours.length);
    expect(hours.length).toBeGreaterThan(20);
  });

  it("judges the break nearest an hour by when programs end, not their breaks", () => {
    // The long show ends at 8:55 and its break at 8:59; the short one ends at
    // 9:04, which is the nearer program end.
    const { entries } = generate({
      startsAt: at(-5),
      maxEntries: 2,
      assignments: [
        collectionAssignment("show", "c", [
          scheduleMedia("long", { durationMs: 60 * MINUTE }),
          scheduleMedia("short", { durationMs: 5 * MINUTE }),
        ]),
      ],
      breaks: breakInputs({
        buckets: { ...ADS, stationIds: FULL.stationIds },
        settings: { clockAlignment: "never" },
      }),
    });

    expect(
      clipIds(entries).map((breaks) =>
        breaks.flat().some((id) => id.startsWith("id")),
      ),
    ).toEqual([false, true]);
  });
});

describe("generation with breaks: clips that miss their target", () => {
  /** Two-minute ads, which leave each of these breaks well off its target. */
  const LONG_ADS = {
    ...EMPTY_BUCKETS,
    commercials: bucketClips("ad", 40, 120),
  };

  it("makes up after a program what the breaks inside it missed", () => {
    const { entries } = generate({
      maxEntries: 1,
      breaks: breakInputs({
        buckets: {
          ...LONG_ADS,
          filler: bucketClips("cartoon", 40, 10),
        },
        settings: { clockAlignment: "every_show" },
        breakPoints: pointsIn(["e1"], [7, 15]),
      }),
    });
    const [first, second, after] = (entries[0]?.breaks ?? []).map(
      ({ clips }) => clips.length,
    );

    // Each inside aims for 2:40 and airs one ad, so 1:20 more is due after.
    expect([first, second]).toEqual([1, 1]);
    expect(after).toBeGreaterThan(1);
    expect(minutesPast(entries[0]?.endsAt ?? 0)).toBeCloseTo(30, 0);
  });

  it.each([
    { name: "one ad", commercials: bucketClips("ad", 1), inside: [14] },
    {
      name: "night-only ads",
      commercials: bucketClips("ad", 40, 30, [
        { startMinute: 2 * 60, endMinute: 4 * 60 },
      ]),
      inside: [],
    },
  ])(
    "makes up what a program's only break missed, with $name",
    ({ commercials, inside }) => {
      const { entries } = generate({
        maxEntries: 1,
        assignments: [episodes(28)],
        breaks: breakInputs({
          settings: { clockAlignment: "every_show" },
          buckets: {
            ...EMPTY_BUCKETS,
            commercials,
            filler: bucketClips("cartoon", 40, 10),
          },
          breakPoints: pointsIn(["e1"], [14]),
        }),
      });

      expect(entries[0]?.breaks?.map(({ offsetMs }) => offsetMs)).toEqual([
        ...inside.map((minutes) => minutes * MINUTE),
        null,
      ]);
      expect(minutesPast(entries[0]?.endsAt ?? 0)).toBeCloseTo(30, 0);
    },
  );

  it("airs nothing after a program whose only break missed nothing", () => {
    const { entries } = generate({
      maxEntries: 1,
      assignments: [episodes(28)],
      breaks: breakInputs({
        settings: { clockAlignment: "every_show" },
        breakPoints: pointsIn(["e1"], [14]),
      }),
    });

    expect(entries[0]?.breaks?.map(({ offsetMs }) => offsetMs)).toEqual([
      14 * MINUTE,
    ]);
    expect(entries[0]?.endsAt).toBe(at(30));
  });

  it("keeps the break before a movie within five minutes all the same", () => {
    const { entries } = generate({
      maxEntries: 1,
      assignments: [
        collectionAssignment("both", "c", [
          scheduleMedia("show", { durationMs: 40 * MINUTE }),
          scheduleMedia("film", { durationMs: 100 * MINUTE }),
        ]),
      ],
      breaks: breakInputs({
        buckets: { ...LONG_ADS, filler: bucketClips("cartoon", 40, 10) },
        settings: {
          clockAlignment: "never",
          adsInShows: "heavy",
          adsInMovies: "heavy",
          movieBreaks: "before_and_after_only",
        },
        movieIds: new Set(["film"]),
        breakPoints: pointsIn(["show"], [10, 20, 30]),
      }),
    });
    const after = entries[0]?.breaks?.at(-1);

    expect(after?.offsetMs).toBeNull();
    expect(
      after?.clips.reduce((sum, { durationMs }) => sum + durationMs, 0),
    ).toBeLessThanOrEqual(5 * MINUTE);
  });

  it.each(["filler", "commercials"] as const)(
    "airs one station ID an hour with a single clip in %s",
    (bucket) => {
      const { entries } = generate({
        maxEntries: 2,
        assignments: [
          collectionAssignment("show", "c", [
            scheduleMedia("a", { durationMs: 45 * MINUTE }),
            scheduleMedia("b", { durationMs: 20 * MINUTE }),
          ]),
        ],
        breaks: breakInputs({
          settings: { clockAlignment: "every_show" },
          buckets: {
            ...EMPTY_BUCKETS,
            [bucket]: bucketClips("one", 1, 60),
            stationIds: FULL.stationIds,
          },
        }),
      });

      // The breaks start at 8:45 and 9:06, the nearer to 9:00.
      expect(
        entries.map(({ breaks = [] }) =>
          breaks.some(({ clips }) =>
            clips.some(({ kind }) => kind === "station_id"),
          ),
        ),
      ).toEqual([false, true]);
    },
  );
});

describe("a show's own bumper", () => {
  const seriesKeys = new Map(
    ["a", "b"].flatMap((prefix) =>
      numberedMedia(prefix, 7, 22).map(({ id }) => [id, `tmdb:${prefix}`]),
    ),
  );
  /** Shows with a bumper of their own, one without, and one of no series. */
  const lineup = (): Partial<GenerateProgrammingOptions> => ({
    ...busy,
    createBlockId: sequentialBlockIds(),
    breaks: breakInputs({
      settings: { clockAlignment: "never", adsInShows: "heavy" },
      buckets: {
        ...ADS,
        bumpers: [
          ...bumperClips("going", 2, "out"),
          ...bumperClips("back-a", 1, "in", { seriesKey: "tmdb:a" }),
          ...bumperClips("back-c", 1, "in", { seriesKey: "tmdb:c" }),
          ...bumperClips("back-any", 1, "in", { seriesKey: null }),
        ],
      },
      breakPoints: pointsIn(
        [...seriesKeys.keys(), "film", "late1", "late2"],
        [6, 12, 18],
      ),
      seriesKeys,
    }),
  });

  it("brings back that show alone, and the general one every other", () => {
    const { entries } = generate(lineup());
    const seen = new Set<string>();

    for (const { mediaItemId, breaks = [] } of entries) {
      for (const { offsetMs, clips } of breaks) {
        if (offsetMs === null) continue;
        expect(clips[0]?.mediaItemId).toMatch(/^going/);
        expect(clips.at(-1)?.mediaItemId).toBe(
          mediaItemId.startsWith("a") ? "back-a-0" : "back-any-0",
        );
        seen.add(mediaItemId.slice(0, 1));
      }
    }
    expect([...seen].sort()).toEqual(["a", "b", "f", "l"]);
  });

  it("never loses the owner's bumper to a show whose turns keep ending on it", () => {
    const ofSeries = (prefix: string) =>
      numberedMedia(prefix, 6, 22).map(({ id }) => [id, prefix] as const);
    const series = new Map([...ofSeries("a"), ...ofSeries("g")]);
    // One break inside each program and none after, as 22 minutes comes to.
    const run = (chunkSize: number) =>
      generateInChunks(
        options({
          createBlockId: sequentialBlockIds(),
          through: at(7 * 24 * 60),
          maxEntries: 1000,
          assignments: [
            {
              ...episodes(22, 6, "a"),
              ordinary: { kind: "programs", count: 2 },
            },
            {
              ...episodes(22, 6, "g"),
              ordinary: { kind: "programs", count: 1 },
            },
          ],
          breaks: breakInputs({
            buckets: {
              ...ADS,
              bumpers: [
                ...bumperClips("owner", 1, "in"),
                ...bumperClips("own-a", 1, "in", { seriesKey: "a" }),
                ...bumperClips("own-g", 1, "in", { seriesKey: "g" }),
              ],
            },
            breakPoints: pointsIn([...series.keys()], [7, 15]),
            seriesKeys: series,
          }),
        }),
        chunkSize,
      );
    const inOne = run(10_000);
    const breaks = inOne.entries.flatMap(({ mediaItemId, breaks = [] }) =>
      breaks.map(({ offsetMs, clips }) => ({
        show: series.get(mediaItemId),
        isAfter: offsetMs === null,
        id: clips.at(-1)?.mediaItemId,
      })),
    );
    const inG = breaks.filter(({ show }) => show === "g");

    expect(breaks.some(({ isAfter }) => isAfter)).toBe(false);
    const owners = [...inG.keys()].filter(
      (index) => inG[index]?.id === "owner-0",
    );
    expect(owners.length).toBeGreaterThan(5);
    // Its own may end one cycle and start the next while the owner's is held.
    for (const [turn, index] of owners.entries()) {
      expect(index - (owners[turn - 1] ?? -1)).toBeLessThanOrEqual(
        MOST_BREAKS_HELD_BACK + 2,
      );
    }
    const repeats = breaks.filter(({ id }, index) => {
      return id === breaks[index - 1]?.id;
    });
    expect(repeats.length).toBeLessThan(breaks.length * 0.02);
    expect(run(7)).toEqual(inOne);
  });

  it("generates the same in chunks, with every show's progress", () => {
    const run = (chunkSize: number) =>
      generateInChunks(options(lineup()), chunkSize);
    const inOne = run(10_000);

    expect(run(1)).toEqual(inOne);
    expect(
      Object.keys(inOne.entries.at(-1)?.clipProgress?.shuffles ?? {}).sort(),
    ).toEqual(["bumper:in", "bumper:in:tmdb:a", "bumper:out", "commercial"]);
  });
});

describe("generation with breaks: held spots", () => {
  /** Two series, and every other item of `busy` its own show. */
  const showKeys = new Map([
    ...[...numberedMedia("a", 7, 22), ...numberedMedia("b", 5, 43)].map(
      ({ id }) => [id, `tmdb:${id.slice(0, 1)}`] as const,
    ),
    ...["film", ...numberedMedia("late", 9, 11).map(({ id }) => id)].map(
      (id) => [id, `file:${id}`] as const,
    ),
  ]);
  const promosFor = (...keys: string[]) => ({
    showKeys,
    generatedPromos: { hours: null, promotableShowKeys: new Set(keys) },
  });
  /** `busy` with the owner's promos and generated ones sharing the bucket. */
  const withSpots = () => ({
    ...busy,
    createBlockId: sequentialBlockIds(),
    breaks: breakInputs({
      ...busy.breaks,
      ...promosFor("tmdb:a", "tmdb:b", "file:film"),
    }),
  });
  const spotsIn = ({ breaks = [] }: GeneratedScheduleEntry) =>
    breaks.flatMap(({ clips }) =>
      clips.filter(({ mediaItemId }) => mediaItemId === null),
    );

  it("airs one between shows, 15 seconds long, with every bucket empty", () => {
    const { entries } = generate({
      assignments: [episodes(22, 7, "a"), episodes(43, 5, "b")],
      breaks: breakInputs({
        buckets: EMPTY_BUCKETS,
        breakPoints: pointsIn(["a1", "b1"], [7, 15]),
        ...promosFor("tmdb:a", "tmdb:b"),
      }),
    });

    expect(entries.length).toBeGreaterThan(20);
    for (const entry of entries) {
      expect(entry.breaks).toEqual([{ offsetMs: null, clips: [HELD_PROMO] }]);
      expect(breaksMs(entry)).toBe(15_000);
      expect(entry).not.toHaveProperty("clipProgress");
    }
  });

  it("holds none in a reservation, or for a program whose show is not known", () => {
    const { entries } = generate(withSpots());
    const unknown = entries.filter(
      ({ mediaItemId }) => !showKeys.has(mediaItemId),
    );

    expect(unknown.map(({ mediaItemId }) => mediaItemId)).toContain(
      "special-1",
    );
    expect(unknown.flatMap(spotsIn)).toEqual([]);
    expect(entries.flatMap(spotsIn).length).toBeGreaterThan(10);
  });

  it("changes nothing on a channel with one show", () => {
    const only = (breaks: BreakInputs) =>
      generate({ assignments: [episodes(22, 7, "a")], breaks });

    expect(
      JSON.stringify(
        only(breakInputs({ buckets: FULL, ...promosFor("tmdb:a") })),
      ),
    ).toBe(JSON.stringify(only(breakInputs({ buckets: FULL }))));
  });

  it.each([1, 2, 7])("holds the same ones in chunks of %i", (chunkSize) => {
    const run = (size: number) => generateInChunks(options(withSpots()), size);
    const inOne = run(10_000);

    expect(inOne.entries.flatMap(spotsIn).length).toBeGreaterThan(10);
    expect(run(chunkSize)).toEqual(inOne);
  });

  it("keeps the owner's shuffle past a break with only a spot, in any chunks", () => {
    const run = (size: number) =>
      generateInChunks(
        options({
          assignments: [episodes(22, 7, "a"), episodes(43, 5, "b")],
          through: at(48 * 60),
          breaks: breakInputs({
            buckets: { ...EMPTY_BUCKETS, promos: bucketClips("promo", 3, 15) },
            ...promosFor("tmdb:a", "tmdb:b"),
          }),
        }),
        size,
      );
    const inOne = run(10_000);
    const owners = clipIds(inOne.entries).flat(2);
    const firstOwners = inOne.entries.findIndex(
      (entry) => entry.clipProgress !== undefined,
    );

    expect(owners.length).toBeGreaterThan(20);
    for (let start = 0; start + 3 <= owners.length; start += 3) {
      expect(new Set(owners.slice(start, start + 3)).size).toBe(3);
    }
    for (const entry of inOne.entries.slice(firstOwners)) {
      expect(entry).toHaveProperty("clipProgress");
    }
    expect(run(1)).toEqual(inOne);
  });
});

describe("generation with breaks: the same answer every time", () => {
  it("gives the entries generated before when every bucket is empty", () => {
    const plain = generate({ ...busy, breaks: undefined });
    const empty = generate({
      ...busy,
      createBlockId: sequentialBlockIds(),
      breaks: breakInputs({
        buckets: EMPTY_BUCKETS,
        breakPoints: pointsIn(["a1"], [7]),
      }),
    });

    expect(JSON.stringify(empty.entries)).toBe(JSON.stringify(plain.entries));
    expect(empty.blocks).toEqual(plain.blocks);
  });

  it("gives the same entries, breaks, and clips twice", () => {
    expect(generate({ ...busy, createBlockId: sequentialBlockIds() })).toEqual(
      generate({ ...busy, createBlockId: sequentialBlockIds() }),
    );
  });

  it.each([1, 2, 7])("gives the same in chunks of %i", (chunkSize) => {
    const inOne = generateInChunks(
      { ...options(busy), createBlockId: sequentialBlockIds() },
      10_000,
    );
    const chunked = generateInChunks(
      { ...options(busy), createBlockId: sequentialBlockIds() },
      chunkSize,
    );

    expect(inOne.entries.length).toBeGreaterThan(40);
    expect(chunked).toEqual(inOne);
  });

  it("sees the same programs ahead wherever coverage stops", () => {
    const long = generate({ ...busy, createBlockId: sequentialBlockIds() });

    for (const hours of [1, 4.7, 9]) {
      const short = generate({
        ...busy,
        createBlockId: sequentialBlockIds(),
        through: at(hours * 60),
      });
      expect(short.entries).toEqual(
        long.entries.slice(0, short.entries.length),
      );
    }
  });
});

describe("generating in steps", () => {
  it("names each program before its breaks, in time to add its points", () => {
    const given = { ...busy, breaks: breakInputs({ buckets: FULL }) };
    const pointsOf = (id: string) => pointsIn([id], [5, 11, 16]).get(id) ?? [];
    const whole = generate({
      ...given,
      breaks: {
        ...given.breaks,
        breakPoints: pointsIn(
          generate(given).entries.map(({ mediaItemId }) => mediaItemId),
          [5, 11, 16],
        ),
      },
    });

    const breakPoints = new Map<string, readonly BreakPoint[]>();
    const steps = programmingSteps(
      options({ ...given, breaks: { ...given.breaks, breakPoints } }),
    );
    const named: string[] = [];
    let step = steps.next();
    while (step.done !== true) {
      named.push(step.value);
      breakPoints.set(step.value, pointsOf(step.value));
      step = steps.next();
    }

    const { entries } = generatedProgramming(step.value);
    expect(entries).toEqual(whole.entries);
    // Only the programs inside specials have no breaks to plan.
    const specials = new Set(
      whole.blocks.flatMap(({ id, reservationId }) =>
        reservationId === null ? [] : [id],
      ),
    );
    expect(specials.size).toBe(2);
    expect(named).toEqual(
      entries
        .filter(({ programmingBlockId }) => !specials.has(programmingBlockId))
        .map(({ mediaItemId }) => mediaItemId),
    );
  });

  it("never pauses on a channel that airs no breaks", () => {
    const steps = programmingSteps(options({ breaks: undefined }));

    expect(steps.next().done).toBe(true);
  });
});
