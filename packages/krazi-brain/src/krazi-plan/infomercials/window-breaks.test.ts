// INFO-003: breaks inside the infomercial window, and before a Special near it.
import { describe, expect, it, vi } from "vitest";

import { breakLength, CLIPS_START } from "../../breaks/clips/fill-break.js";
import type {
  BreakInputs,
  BreakSettings,
  ChannelBuckets,
} from "../../breaks/contracts.js";
import { programEndsAt } from "../../breaks/entry-breaks.js";
import type { GeneratedScheduleEntry } from "../../schedule/contracts.js";
import { hash32 } from "../../schedule/seeded-hash.js";
import { DEFAULT_BREAK_SETTINGS } from "../../breaks/default-break-settings.js";
import {
  bucketClips,
  bumperClips,
  EMPTY_BUCKETS,
} from "../../testing/channel-buckets.js";
import {
  infomercial,
  infomercials,
  isInfomercial,
  nightly,
} from "../../testing/infomercials.js";
import {
  collectionAssignment,
  generatedProgramming,
  generateInChunks,
  programmingRule,
  sequentialBlockIds,
} from "../../testing/programming-assignments.js";
import { itemsReservation } from "../../testing/reservations.js";
import { numberedMedia, scheduleMedia } from "../../testing/schedule-media.js";
import {
  generateProgramming,
  type GenerateProgrammingOptions,
} from "../generate-programming.js";

// The drawn lineups ask for the same local times over and over, which was most
// of what they cost. These are the real answers, each worked out once.
vi.mock(import("../../calendar/local-time.js"), async (importOriginal) => {
  const real = await importOriginal();
  const remembered = <Answer>(
    convert: (instant: number, timeZone: string) => Answer,
  ) => {
    const answers = new Map<string, Answer>();
    return (instant: number, timeZone: string) => {
      const key = `${instant}:${timeZone}`;
      const answer = answers.get(key) ?? convert(instant, timeZone);
      answers.set(key, answer);
      return answer;
    };
  };
  return {
    ...real,
    toLocalTime: remembered(real.toLocalTime),
    offsetAt: remembered(real.offsetAt),
  };
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const MIDNIGHT = Date.UTC(2027, 0, 6);

/** The instant of a UTC `H:MM` or `H:MM:SS`, `day` days after the first midnight. */
const at = (time: string, day = 0) => {
  const [hours = 0, minutes = 0, seconds = 0] = time.split(":").map(Number);
  return MIDNIGHT + day * DAY + (hours * 60 + minutes) * MINUTE + seconds * 1e3;
};

const show = (minutes: number, prefix = "e") =>
  collectionAssignment(
    `show-${prefix}`,
    `c-${prefix}`,
    numberedMedia(prefix, 40, minutes),
  );

const ADS: Partial<ChannelBuckets> = { commercials: bucketClips("ad", 60) };

function breakInputs(
  buckets: Partial<ChannelBuckets> = ADS,
  settings: Partial<BreakSettings> = {},
  overrides: Partial<BreakInputs> = {},
): BreakInputs {
  return {
    settings: { ...DEFAULT_BREAK_SETTINGS, ...settings },
    buckets: { ...EMPTY_BUCKETS, ...buckets },
    progress: CLIPS_START,
    previousProgramEndsAt: null,
    breakPoints: new Map(),
    movieIds: new Set(),
    ...overrides,
  };
}

/** By default 22-minute shows from 1:55, so the first ends at 2:17. */
function options(
  overrides: Partial<GenerateProgrammingOptions> = {},
): GenerateProgrammingOptions {
  return {
    channelSeed: 0x5d4886b3,
    programmingSeed: 0x1234abcd,
    rebuildCount: 0,
    marathons: { chancePercent: 0, minOrdinaryRounds: 2 },
    assignments: [show(22)],
    rules: [],
    reservations: [],
    timeZone: "UTC",
    latestTurn: undefined,
    progress: [],
    startsAt: at("1:55"),
    through: at("6:00"),
    nextSequenceNumber: 0,
    maxEntries: 5000,
    createBlockId: sequentialBlockIds(),
    breaks: breakInputs(),
    infomercials: nightly(infomercials(4)),
    ...overrides,
  };
}

const generate = (overrides: Partial<GenerateProgrammingOptions> = {}) =>
  generatedProgramming(generateProgramming(options(overrides))).entries;

const ids = (entries: readonly GeneratedScheduleEntry[]) =>
  entries.map(({ mediaItemId }) => mediaItemId);
const clock = (instant: number) =>
  new Date(instant).toISOString().slice(11, 19);
const starts = (entries: readonly GeneratedScheduleEntry[]) =>
  entries.map(({ startsAt }) => clock(startsAt));
/** The clips of the break after an entry's program. */
const after = (entry: GeneratedScheduleEntry | undefined) =>
  entry?.breaks?.find(({ offsetMs }) => offsetMs === null)?.clips ?? [];
const special = (startsAt: number) =>
  itemsReservation("special", startsAt, startsAt + 30 * MINUTE, [
    scheduleMedia("special", { durationMs: 30 * MINUTE }),
  ]);

describe("the catch-up block", () => {
  it.each(["every_couple_of_hours", "every_show"] as const)(
    "runs from a show ending at 2:17 to 2:30, and the window stays on the half hour, on %s",
    (clockAlignment) => {
      const entries = generate({
        breaks: breakInputs(ADS, { clockAlignment }),
      });

      expect(starts(entries).slice(0, 7)).toEqual([
        "01:55:00",
        "02:30:00",
        "03:00:00",
        "03:30:00",
        "04:00:00",
        // It ends at 4:58, and its break at To.
        "04:30:00",
        "05:00:00",
      ]);
      expect(entries.map(isInfomercial).slice(0, 7)).toEqual([
        false,
        true,
        true,
        true,
        true,
        true,
        false,
      ]);
      expect(after(entries[0])).toHaveLength(26);
    },
  );

  it("leaves the show's own break its length, and adds no other", () => {
    const breaks = breakInputs(
      ADS,
      {},
      {
        breakPoints: new Map([
          ["e1", [{ offsetMs: 11 * MINUTE, evidence: "owner" as const }]],
        ]),
      },
    );
    const [first, second] = generate({ breaks });

    expect(first?.breaks?.map(({ offsetMs }) => offsetMs)).toEqual([
      11 * MINUTE,
      null,
    ]);
    // Ten minutes an hour is the most every couple of hours allows.
    expect(first?.breaks?.[0]?.clips.length).toBeLessThanOrEqual(8);
    expect(second?.startsAt).toBe(at("2:30"));
  });

  it("repeats twenty ads to fill 29 minutes, none back to back", () => {
    const [first, second] = generate({
      assignments: [show(24)],
      startsAt: at("1:37"),
      breaks: breakInputs({ commercials: bucketClips("ad", 20) }),
    });
    const clips = after(first).map(({ mediaItemId }) => mediaItemId);

    expect(clips).toHaveLength(58);
    expect(new Set(clips.slice(0, 20)).size).toBe(20);
    for (const [index, id] of clips.entries()) {
      expect(id).not.toBe(clips[index + 1]);
    }
    expect(second?.startsAt).toBe(at("2:30"));
    // What the next break must not air is all of it.
    expect(new Set(first?.clipProgress?.lastBreakMediaItemIds).size).toBe(20);
  });

  it("gives none to a show that ends on time", () => {
    const [first] = generate({ startsAt: at("1:38:20") });

    // It ends at 2:00:20, so an ordinary break is all it gets.
    expect(after(first).length).toBeLessThanOrEqual(8);
  });

  it("stays within 29 minutes when its clips do not divide them", () => {
    const [first, second] = generate({
      startsAt: at("1:38:40"),
      breaks: breakInputs({ commercials: bucketClips("ad", 60, 45) }),
    });

    // From 2:00:40 a 39th ad would come nearer the target, but end at 29:15.
    expect(after(first)).toHaveLength(38);
    expect(second?.startsAt).toBe(at("2:29:10"));
  });

  it("leaves out a clip that would end it over 30 seconds late", () => {
    const [first, second] = generate({
      breaks: breakInputs({ commercials: bucketClips("ad", 60, 140) }),
    });

    // A sixth would end at 2:31, nearer the half hour than five do.
    expect(after(first)).toHaveLength(5);
    expect(second?.startsAt).toBe(at("2:28:40"));
  });

  it.each([
    {
      name: "none ends by To",
      bucket: nightly(infomercials(4, 10), {
        window: { startMinute: 120, endMinute: 140 },
      }),
    },
    {
      name: "none is allowed at that hour",
      bucket: nightly([
        infomercial("info-1", 28, {
          hours: [{ startMinute: 240, endMinute: 300 }],
        }),
      ]),
    },
  ])("gives none when $name", ({ bucket }) => {
    const plain = generate({ infomercials: undefined });
    const [first, second] = generate({ infomercials: bucket });

    expect(after(first).length).toBeLessThanOrEqual(8);
    expect(second?.mediaItemId).toBe("e2");
    expect(second?.startsAt).toBe(plain[1]?.startsAt);
  });

  it("gives none when an infomercial fits before To only without it", () => {
    const [first, second] = generate({
      infomercials: nightly(infomercials(4, 10), {
        window: { startMinute: 120, endMinute: 155 },
      }),
    });

    expect(after(first).length).toBeLessThanOrEqual(8);
    expect(second && isInfomercial(second)).toBe(true);
    expect(second?.endsAt).toBeLessThanOrEqual(at("2:35"));
  });

  it.each([
    ["2:17:00", "02:30:00"],
    ["2:17:10", "02:30:10"],
    // One ad fewer would end these ten seconds before the hours open.
    ["2:17:20", "02:30:20"],
    ["2:17:50", "02:30:20"],
  ])(
    "reaches infomercials allowed only from 2:30 when the show ends at %s",
    (endsAt, startsAt) => {
      const [first, second] = generate({
        startsAt: at(endsAt) - 22 * MINUTE,
        infomercials: nightly(
          infomercials(4).map((item) => ({
            ...item,
            hours: [{ startMinute: 150, endMinute: 300 }],
          })),
        ),
      });

      expect(after(first).length).toBeGreaterThan(20);
      expect(second && isInfomercial(second)).toBe(true);
      expect(second && clock(second.startsAt)).toBe(startsAt);
    },
  );

  describe("filled a second time, to reach infomercials allowed from 2:30", () => {
    /** The first show ends at `endsAt`, and its first filling before 2:30. */
    const endingAt = (
      endsAt: string,
      overrides: Partial<GenerateProgrammingOptions> = {},
    ) =>
      generate({
        startsAt: at(endsAt) - 22 * MINUTE,
        infomercials: nightly(from230),
        ...overrides,
      });
    const from230 = infomercials(4).map((item) => ({
      ...item,
      hours: [{ startMinute: 150, endMinute: 300 }],
    }));

    it("still never ends over 30 seconds late", () => {
      // Five ads end at 2:28:40, and a sixth would reach 2:31:00.
      const [first, second] = endingAt("2:17:00", {
        breaks: breakInputs({ commercials: bucketClips("ad", 60, 140) }),
      });

      expect(after(first).length).toBeLessThan(5);
      expect(second?.mediaItemId).toBe("e2");
    });

    it("still stops at a Special's start", () => {
      // The ad that would reach 2:30:20 crosses it.
      const [first, second] = endingAt("2:17:20", {
        reservations: [special(at("2:30:10"))],
      });

      expect(first?.endsAt).toBeLessThanOrEqual(at("2:30:10"));
      expect(second).toMatchObject({
        mediaItemId: "special",
        startsAt: at("2:30:10"),
      });
    });

    it("still airs none that would leave no infomercial time before To", () => {
      const endingBy = (seconds: number) =>
        endingAt("2:17:20", {
          infomercials: nightly(
            from230.map((item) => ({
              ...item,
              // From 2:30:20 it ends this long before To, at 2:59.
              durationMs: 28 * MINUTE + (40 - seconds) * SECOND,
            })),
            { window: { startMinute: 120, endMinute: 179 } },
          ),
        });

      expect(after(endingBy(0)[0])).toHaveLength(26);
      expect(after(endingBy(-1)[0]).length).toBeLessThanOrEqual(8);
    });

    it("starts from the clip progress before the block, not the first filling's", () => {
      // Twenty seconds sooner, the first filling airs the same 26 ads.
      const [once] = endingAt("2:17:00");
      const [twice] = endingAt("2:17:20");

      expect(after(once)).toHaveLength(26);
      expect(after(twice)).toEqual(after(once));
      expect(twice?.clipProgress).toEqual(once?.clipProgress);
    });
  });

  it("gives none to a Special's program airing at From", () => {
    const parts = numberedMedia("part", 2, 27);
    const entries = generate({
      startsAt: at("1:50"),
      reservations: [
        itemsReservation("special", at("1:50"), at("2:44"), parts),
      ],
    });

    expect(entries[0]?.breaks).toBeUndefined();
    expect(entries[0]?.endsAt).toBe(at("2:17"));
    expect(entries[1]).toMatchObject({
      mediaItemId: "part2",
      startsAt: at("2:17"),
    });
  });

  it("goes to the show airing at From, not to one that ended before it", () => {
    const entries = generate({
      startsAt: at("1:37"),
      breaks: breakInputs({ commercials: bucketClips("ad", 2, 15) }),
    });

    // One ends at 1:59 with two ads, which repeat only after the next.
    expect(after(entries[0])).toHaveLength(2);
    expect(entries[1]?.mediaItemId).toBe("e2");
    expect(after(entries[1])).toHaveLength(34);
    expect(entries[2]).toMatchObject({ startsAt: at("2:30") });
  });

  it("gives none when a show ends exactly as the window opens", () => {
    const entries = generate({
      startsAt: at("1:38"),
      infomercials: nightly(infomercials(4), {
        window: { startMinute: 135, endMinute: 300 },
      }),
      assignments: [show(37)],
    });

    expect(entries[0]?.mediaItemId).toBe("e1");
    expect(
      breakLength({ offsetMs: null, clips: after(entries[0]) }),
    ).toBeLessThan(7 * MINUTE);
  });

  it.each([
    { name: "on Never", breaks: breakInputs(ADS, { clockAlignment: "never" }) },
    {
      name: "with no commercials or filler",
      breaks: breakInputs({ promos: bucketClips("promo", 3, 15) }),
    },
  ])("airs none $name, and lines nothing up", ({ breaks }) => {
    const entries = generate({ breaks });

    for (const entry of entries) {
      // Light is four minutes an hour, so no break is over two.
      expect(
        breakLength({ offsetMs: null, clips: after(entry) }),
      ).toBeLessThanOrEqual(2 * MINUTE);
    }
    expect(entries.filter(isInfomercial).length).toBeGreaterThan(3);
  });

  it("stops at a Special's start", () => {
    const entries = generate({ reservations: [special(at("2:25"))] });

    expect(starts(entries).slice(0, 2)).toEqual(["01:55:00", "02:25:00"]);
    expect(entries[0]?.endsAt).toBe(at("2:25"));
  });

  it("pushes out nothing that would air before a near Special", () => {
    const entries = generate({ reservations: [special(at("2:46"))] });

    // 28 minutes from 2:17 end at 2:45, which leaves one for ads.
    expect(starts(entries).slice(0, 3)).toEqual([
      "01:55:00",
      "02:18:00",
      "02:46:00",
    ]);
    expect(entries.map(isInfomercial)[1]).toBe(true);
  });

  it("runs once a night, and no other break is longer than before", () => {
    const week = { startsAt: at("0:10"), through: at("0:00", 7) };
    const breaks = breakInputs(
      ADS,
      {},
      {
        breakPoints: new Map(
          numberedMedia("e", 40, 22).map(({ id }) => [
            id,
            [{ offsetMs: 11 * MINUTE, evidence: "owner" as const }],
          ]),
        ),
      },
    );
    // An hour of show takes ten minutes at most, and of infomercial 25.
    const most = (entry: GeneratedScheduleEntry) =>
      (entry.durationMs * (isInfomercial(entry) ? 25 : 10)) / 60 + 30 * SECOND;
    const over = (entries: readonly GeneratedScheduleEntry[]) =>
      entries.filter(
        (entry) =>
          entry.endsAt - entry.startsAt - entry.durationMs > most(entry),
      );
    const longOnes = over(generate({ ...week, breaks }));

    expect(
      over(generate({ ...week, breaks, infomercials: undefined })),
    ).toEqual([]);
    expect(longOnes.length).toBeGreaterThan(2);
    const nights = longOnes.map((entry) => {
      const day = Math.floor((entry.startsAt - MIDNIGHT) / DAY);
      expect(entry.startsAt).toBeLessThan(at("2:00", day));
      expect(programEndsAt(entry)).toBeGreaterThan(at("2:00", day));
      return day;
    });
    expect(new Set(nights).size).toBe(nights.length);
  });
});

describe("breaks after infomercials", () => {
  it("plays whatever the window airs whole", () => {
    const point = { offsetMs: 10 * MINUTE, evidence: "owner" as const };
    const entries = generate({
      breaks: breakInputs(
        ADS,
        { clockAlignment: "every_show" },
        {
          breakPoints: new Map([["info-1", [point]]]),
        },
      ),
      infomercials: nightly(infomercials(1, 22)),
    });
    const aired = entries.filter(isInfomercial);

    expect(aired.length).toBeGreaterThan(3);
    for (const { breaks } of aired) {
      expect(breaks?.map(({ offsetMs }) => offsetMs)).toEqual([null]);
    }
  });

  it("lines a movie up like the rest", () => {
    const entries = generate({
      startsAt: at("2:00"),
      infomercials: nightly([infomercial("info-film", 80)]),
      breaks: breakInputs(
        ADS,
        { movieBreaks: "before_and_after_only" },
        {
          movieIds: new Set(["info-film"]),
        },
      ),
    });

    expect(entries[0]?.endsAt).toBe(at("3:30"));
  });

  it.each(["every_couple_of_hours", "every_show", "never"] as const)(
    "ends by To though the half hour is later, on %s",
    (clockAlignment) => {
      const entries = generate({
        startsAt: at("4:10"),
        infomercials: nightly(infomercials(2), {
          window: { startMinute: 120, endMinute: 4 * 60 + 39 },
        }),
        breaks: breakInputs(ADS, { clockAlignment, adsInShows: "heavy" }),
      });

      expect(entries[0]?.endsAt).toBe(at("4:39"));
      expect(entries[1]?.mediaItemId).toBe("e1");
    },
  );
});

describe("break planning near a Special, with the window", () => {
  const beforeSpecial = (
    lineup: Partial<GenerateProgrammingOptions>,
    startsAt: number,
    settings: Partial<BreakSettings> = {},
  ) => {
    const run = (breaks: BreakInputs | undefined) =>
      generate({ ...lineup, breaks, reservations: [special(startsAt)] }).filter(
        (entry) => entry.startsAt < startsAt,
      );
    return {
      plain: run(undefined),
      withBreaks: run(breakInputs(ADS, settings)),
    };
  };

  it("keeps a show that starts just before From ahead of it", () => {
    const { plain, withBreaks } = beforeSpecial(
      { startsAt: at("1:15") },
      at("3:30"),
    );

    expect(starts(plain)[2]).toBe("01:59:00");
    expect(ids(withBreaks)).toEqual(ids(plain));
    expect(withBreaks[2]?.mediaItemId).toBe("e3");
    expect(withBreaks[2]?.startsAt).toBeLessThan(at("2:00"));
  });

  it("airs an infomercial that would end just before To", () => {
    const { plain, withBreaks } = beforeSpecial(
      { startsAt: at("4:03") },
      at("5:10"),
    );

    expect(starts(plain)).toEqual(["04:03:00", "04:31:00"]);
    expect(ids(withBreaks)).toEqual(ids(plain));
    expect(withBreaks[1]?.startsAt).toBeLessThanOrEqual(at("4:32"));
  });

  it("sees the show that airs when the next infomercial would cross the Special", () => {
    const { plain, withBreaks } = beforeSpecial(
      { startsAt: at("2:00"), assignments: [show(10)] },
      at("2:50"),
    );

    expect(plain.map(isInfomercial)).toEqual([true, false, false]);
    expect(ids(withBreaks)).toEqual(ids(plain));
  });

  it("keeps a show ahead of a shorter infomercial once a long one stops waiting", () => {
    const { plain, withBreaks } = beforeSpecial(
      {
        startsAt: at("3:37"),
        channelSeed: 8,
        programmingSeed: 7,
        infomercials: nightly([
          infomercial("info-1", 60),
          infomercial("info-2", 10),
        ]),
      },
      at("4:24"),
      { clockAlignment: "every_show" },
    );

    // From just after 4:00 the hour-long one no longer ends by To, so it would
    // lose its turn to the short one, which would air in place of e2.
    expect(ids(plain)).toEqual(["e1", "e2"]);
    expect(ids(withBreaks)).toEqual(ids(plain));
    expect(withBreaks[1]?.startsAt).toBeLessThanOrEqual(at("4:00"));
  });

  it("stays off air until the Special once a show is deferred before From", () => {
    const { withBreaks } = beforeSpecial(
      {
        startsAt: at("1:20"),
        assignments: [show(30)],
        infomercials: nightly(infomercials(2, 10)),
      },
      at("2:15"),
    );

    expect(ids(withBreaks)).toEqual(["e1"]);
    expect(withBreaks[0]?.endsAt).toBeLessThan(at("2:00"));
  });

  it("never pushes a program out, whatever rules and hours do", () => {
    for (let run = 0; run < 150; run += 1) {
      const lineup = drawn(run);
      const aired = (breaks: BreakInputs | undefined) =>
        ids(
          generate({ ...lineup, breaks }).filter(
            ({ startsAt }) => startsAt < lineup.through,
          ),
        );
      const plain = aired(undefined);

      // Ads can carry the last one's end into the window, with room for more.
      expect(aired(lineup.breaks).slice(0, plain.length)).toEqual(plain);
    }
  });

  it("generates the same in chunks of any size", () => {
    for (let run = 0; run < 10; run += 1) {
      const inChunks = (chunkSize: number) =>
        generateInChunks(
          options({
            ...drawn(run),
            through: at("12:00"),
            createBlockId: sequentialBlockIds(),
          }),
          chunkSize,
        );

      expect(inChunks(1)).toEqual(inChunks(5000));
    }
  });
});

/** A lineup drawn from `run`, up to a Special within three hours. */
function drawn(run: number) {
  const draw = (key: string, most: number) =>
    hash32(`window:${run}:${key}`) % most;
  const window = (key: string) => {
    const startMinute = 60 + draw(`${key}-start`, 260);
    return {
      startMinute,
      endMinute: startMinute + 10 + draw(`${key}-for`, 90),
    };
  };
  const specialAt = MIDNIGHT + (140 + draw("special", 200)) * MINUTE;
  return {
    startsAt: specialAt - (20 + draw("room", 161)) * MINUTE,
    through: specialAt,
    assignments: [
      show(11 + draw("a", 40), "a"),
      show(9 + draw("b", 90), "b"),
      { ...show(8 + draw("c", 60), "c"), participation: "rule_only" as const },
    ],
    rules: [
      programmingRule("feature", ["show-c"], {
        behavior: "feature",
        conditions: { window: window("feature") },
      }),
    ],
    reservations: [special(specialAt)],
    infomercials: nightly(
      Array.from({ length: 1 + draw("count", 6) }, (_, index) =>
        infomercial(`info-${index}`, 5 + draw(`length-${index}`, 60), {
          hours: index % 2 === 0 ? null : [window(`hours-${index}`)],
        }),
      ),
    ),
    breaks: breakInputs(
      {
        commercials: bucketClips("ad", draw("ads", 3) * 15),
        filler: bucketClips("cartoon", 3, 200),
        promos: bucketClips("promo", 3, 15),
        bumpers: bumperClips("bumper", 2, null),
      },
      {
        clockAlignment: (
          ["every_couple_of_hours", "every_show", "never"] as const
        )[run % 3],
        adsInShows: "heavy",
      },
      { movieIds: new Set(["b1", "b3", "info-1"]) },
    ),
  };
}
