// INFO-002: infomercials air in place of turns while their window is open.
import { describe, expect, it } from "vitest";

import { CLIPS_START } from "../../breaks/clips/fill-break.js";
import { SHUFFLE_START } from "../../breaks/clips/shuffle-cycle.js";
import type { GeneratedScheduleEntry } from "../../schedule/contracts.js";
import { defaultBreakSettings } from "../../testing/break-settings.js";
import { bucketClips, EMPTY_BUCKETS } from "../../testing/channel-buckets.js";
import {
  collectionAssignment,
  generatedProgramming,
  generateInChunks,
  itemAssignment,
  programmingRule,
  sequentialBlockIds,
} from "../../testing/programming-assignments.js";
import {
  collectionReservation,
  itemsReservation,
} from "../../testing/reservations.js";
import { numberedMedia, scheduleMedia } from "../../testing/schedule-media.js";
import type { Infomercial, InfomercialInputs } from "../contracts.js";
import { breakTiming } from "../entry-timing.js";
import {
  generateProgramming,
  type GenerateProgrammingOptions,
  runProgramming,
} from "../generate-programming.js";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MIDNIGHT = Date.UTC(2027, 0, 6);

/** The instant of a UTC `H:MM`, `day` days after the first midnight. */
const at = (time: string, day = 0) => {
  const [hours = 0, minutes = 0] = time.split(":").map(Number);
  return MIDNIGHT + day * DAY + (hours * 60 + minutes) * MINUTE;
};

/** An infomercial of `minutes`, allowed at any hour unless given its own. */
const infomercial = (
  id: string,
  minutes: number,
  overrides: Partial<Infomercial> = {},
): Infomercial => ({
  mediaItemId: id,
  title: `Title ${id}`,
  status: "available",
  durationMs: minutes * MINUTE,
  hours: null,
  ...overrides,
});

const infomercials = (count: number, minutes = 28) =>
  Array.from({ length: count }, (_, index) =>
    infomercial(`info-${index + 1}`, minutes),
  );

/** One of each kind of program a window from 2:00 to 5:00 could never air. */
const neverAirs = [
  infomercial("info-gone", 28, { status: "missing" }),
  infomercial("info-blink", 0.01),
  infomercial("info-unknown", 0, { durationMs: null }),
  infomercial("info-long", 181),
];

/** A window from 2:00 to 5:00 airing `programs`. */
const nightly = (
  programs: readonly Infomercial[],
  overrides: Partial<InfomercialInputs> = {},
): InfomercialInputs => ({
  window: { startMinute: 120, endMinute: 300 },
  programs,
  progress: null,
  ...overrides,
});

const show = (prefix: string, minutes: number, programs = 3, count = 40) =>
  collectionAssignment(
    `show-${prefix}`,
    `c-${prefix}`,
    numberedMedia(prefix, count, minutes),
    { ordinary: { kind: "programs", count: programs } },
  );

function options(
  overrides: Partial<GenerateProgrammingOptions> = {},
): GenerateProgrammingOptions {
  return {
    channelSeed: 0x5d4886b3,
    programmingSeed: 0x1234abcd,
    rebuildCount: 0,
    marathons: { chancePercent: 0, minOrdinaryRounds: 2 },
    assignments: [show("e", 30)],
    rules: [],
    reservations: [],
    timeZone: "UTC",
    latestTurn: undefined,
    progress: [],
    startsAt: at("1:20"),
    through: at("6:00"),
    nextSequenceNumber: 0,
    maxEntries: 5000,
    createBlockId: sequentialBlockIds(),
    ...overrides,
  };
}

const generate = (overrides: Partial<GenerateProgrammingOptions> = {}) =>
  generatedProgramming(generateProgramming(options(overrides)));

const isInfomercial = ({ mediaItemId }: { mediaItemId: string }) =>
  mediaItemId.startsWith("info-");
const ids = (entries: readonly GeneratedScheduleEntry[]) =>
  entries.map(({ mediaItemId }) => mediaItemId);
/** The infomercials aired on each night, by the day it falls in. */
const nightsOf = (entries: readonly GeneratedScheduleEntry[]) =>
  Map.groupBy(entries.filter(isInfomercial), ({ startsAt }) =>
    Math.floor((startsAt - MIDNIGHT) / DAY),
  );
const clock = ({ startsAt }: { startsAt: number }) =>
  new Date(startsAt).toISOString().slice(11, 16);

describe("airing the infomercial window", () => {
  it("lets the show airing at From finish, and gives back at To", () => {
    const { entries } = generate({ infomercials: nightly(infomercials(3)) });

    // 1:20, 1:50, then infomercials from 2:20 until the next would pass 5:00.
    expect(entries.map(clock).slice(0, 9)).toEqual([
      "01:20",
      "01:50",
      "02:20",
      "02:48",
      "03:16",
      "03:44",
      "04:12",
      "04:40",
      "05:10",
    ]);
    expect(entries.map(isInfomercial).slice(0, 9)).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    for (const [index, entry] of entries.entries()) {
      expect(entry.sequenceNumber).toBe(index);
    }
  });

  it("airs every infomercial once before one repeats, across nights", () => {
    const { entries } = generate({
      infomercials: nightly(infomercials(3, 80)),
      through: at("6:00", 2),
    });
    const aired = ids(entries.filter(isInfomercial));

    expect(aired.length).toBeGreaterThan(3);
    expect(new Set(aired.slice(0, 3)).size).toBe(3);
  });

  it("defers one that would pass To, which opens the next night", () => {
    const run = (endMinute: number) =>
      generate({
        startsAt: at("1:55"),
        through: at("6:00", 1),
        infomercials: nightly(infomercials(4), {
          window: { startMinute: 120, endMinute },
        }),
      }).entries;
    const entries = run(300);
    const aired = entries.filter(isInfomercial);

    // Five of 28 minutes from 2:25 reach 4:45, where a sixth would pass 5:00.
    expect(clock(aired[4] ?? { startsAt: 0 })).toBe("04:17");
    expect(entries.map(clock)[6]).toBe("04:45");
    expect(entries[6]?.mediaItemId).toBe("e2");
    expect(aired[5]?.startsAt).toBeGreaterThanOrEqual(at("2:00", 1));
    // A window that stays open airs the same order, so none was passed over.
    expect(ids(aired).slice(0, 8)).toEqual(
      ids(run(660).filter(isInfomercial)).slice(0, 8),
    );
  });

  it("tries no shorter one once the night's first has aired", () => {
    const run = (endMinute: number) =>
      ids(
        generate({
          assignments: [show("e", 15)],
          startsAt: at("1:30"),
          through: at("6:00", 6),
          infomercials: nightly(
            [...infomercials(3), infomercial("info-long", 55)],
            { window: { startMinute: 120, endMinute } },
          ),
        }).entries.filter(isInfomercial),
      ).slice(0, 10);

    // The long one follows no other before 3:20, yet keeps its place.
    expect(run(200)).toContain("info-long");
    expect(run(200)).toEqual(run(1080));
  });

  it("airs nothing of a rule's after the show airing at From ends", () => {
    const { entries } = generate({
      assignments: [
        show("e", 30),
        { ...show("horror", 25), participation: "rule_only" },
      ],
      rules: [
        programmingRule("horror", ["show-horror"], {
          behavior: "feature",
          priority: 5,
          conditions: { window: { startMinute: 60, endMinute: 240 } },
        }),
      ],
      startsAt: at("1:00"),
      infomercials: nightly(infomercials(3)),
    });
    const horror = entries.filter(({ mediaItemId }) =>
      mediaItemId.startsWith("horror"),
    );

    expect(horror.map(clock)).toEqual(["01:00", "01:25", "01:50"]);
    expect(entries[3]).toMatchObject({ startsAt: at("2:15") });
    expect(isInfomercial(entries[3] ?? { mediaItemId: "" })).toBe(true);
  });

  it("airs a Special at its exact time, defers what would cross it, and resumes after", () => {
    const programs = infomercials(4);
    const special = itemsReservation("special", at("3:00"), at("3:30"), [
      scheduleMedia("special", { durationMs: 30 * MINUTE }),
    ]);
    const { entries, blocks } = generate({
      startsAt: at("1:30"),
      infomercials: nightly(programs),
      reservations: [special],
    });
    const plain = generate({
      startsAt: at("1:30"),
      infomercials: nightly(programs),
    });

    // 2:00 and 2:28; a third would end at 3:24, and no show fits in 4 minutes.
    expect(entries.slice(1, 5).map(clock)).toEqual([
      "02:00",
      "02:28",
      "03:00",
      "03:30",
    ]);
    expect(entries[3]?.mediaItemId).toBe("special");
    expect(ids(entries.filter(isInfomercial)).slice(0, 4)).toEqual(
      ids(plain.entries.filter(isInfomercial)).slice(0, 4),
    );
    expect(
      blocks.map(({ reservationId, isInfomercialWindow }) =>
        isInfomercialWindow ? "window" : (reservationId ?? "turn"),
      ),
    ).toEqual(["turn", "window", "special", "window", "turn"]);
  });

  it("keeps the turn of one a Special defers, though a shorter one would fit", () => {
    const firsts = new Set<string | undefined>();
    for (const channelSeed of [1, 2, 3, 4, 5, 6]) {
      const run = (reservations: GenerateProgrammingOptions["reservations"]) =>
        generate({
          channelSeed,
          startsAt: at("2:00"),
          infomercials: nightly([
            infomercial("info-long", 28),
            infomercial("info-short", 10),
          ]),
          reservations,
        }).entries;
      const [first] = run([]);
      firsts.add(first?.mediaItemId);

      // The long one crosses 2:20 whether its turn comes at 2:00 or at 2:10.
      expect(
        run([
          itemsReservation("special", at("2:20"), at("3:00"), [
            scheduleMedia("special", { durationMs: 40 * MINUTE }),
          ]),
        ])
          .filter(({ startsAt }) => startsAt <= at("3:00"))
          .map((entry) => [clock(entry), entry.mediaItemId]),
      ).toEqual([
        ...(first?.mediaItemId === "info-short"
          ? [["02:00", "info-short"]]
          : []),
        ["02:20", "special"],
        ["03:00", "info-long"],
      ]);
    }
    expect(firsts).toEqual(new Set(["info-long", "info-short"]));
  });

  it("resumes shows at the turn and the episode that would have followed", () => {
    const lineup = {
      assignments: [show("a", 30, 3), show("b", 30, 2), show("c", 30, 1)],
      through: at("20:00"),
    };
    const plain = generate(lineup);
    const { entries, blocks } = generate({
      ...lineup,
      infomercials: nightly(infomercials(3)),
    });
    const shows = entries.filter((entry) => !isInfomercial(entry));
    const windowBlock = blocks.findIndex((block) => block.isInfomercialWindow);

    // The interrupted turn is over: its missing episodes air on its next turn.
    const sources = (list: typeof blocks) =>
      list.flatMap(({ assignmentId }) => assignmentId ?? []);
    expect(sources(blocks).slice(0, 8)).toEqual(
      sources(plain.blocks).slice(0, 8),
    );
    for (const prefix of ["a", "b", "c"]) {
      const episodes = ids(shows).filter((id) => id.startsWith(prefix));
      expect(episodes).toEqual(
        episodes.map((_, index) => `${prefix}${index + 1}`),
      );
    }
    expect(blocks[windowBlock]).toMatchObject({
      assignmentId: null,
      reservationId: null,
      source: null,
      winningRuleId: null,
      size: null,
      marathon: false,
    });
    expect(blocks[windowBlock + 1]?.checkpoint.nextMemberPositions).toEqual(
      plain.blocks[windowBlock]?.checkpoint.nextMemberPositions,
    );
  });

  it("ends the unfinished turn it interrupts", () => {
    const { entries, blocks } = generate({
      assignments: [show("a", 30, 3), show("b", 30, 3)],
      startsAt: at("1:00"),
      infomercials: nightly(infomercials(3)),
    });
    const [first, , last] = blocks;

    expect(
      entries.filter(
        ({ programmingBlockId }) => programmingBlockId === first?.id,
      ),
    ).toHaveLength(2);
    expect(last?.assignmentId).not.toBe(first?.assignmentId);
  });

  it("keeps one block for a night", () => {
    const { blocks } = generate({
      infomercials: nightly(infomercials(3)),
      through: at("6:00", 1),
    });

    expect(
      blocks
        .filter((block) => block.isInfomercialWindow)
        .map(({ startsAt }) => Math.floor((startsAt - MIDNIGHT) / DAY)),
    ).toEqual([0, 1]);
  });

  it("starts a new block each night, even with nothing aired between them", () => {
    const { blocks } = generate({
      startsAt: at("2:00"),
      infomercials: nightly(infomercials(3)),
      reservations: [itemsReservation("dark", at("4:00"), at("2:30", 1), [])],
      through: at("4:00", 1),
    });

    expect(
      blocks
        .filter((block) => block.isInfomercialWindow)
        .map(({ startsAt }) => startsAt),
    ).toEqual([at("2:00"), at("2:30", 1)]);
  });

  it("asks no window in the hours it is closed, on either daylight-saving night", () => {
    // Chicago goes forward on 14 March 2027 and back on 7 November 2027.
    const nights = [
      { from: "2027-03-14T07:00Z", first: "08:00", end: "10:00" },
      { from: "2027-11-07T05:00Z", first: "08:00", end: "11:00" },
    ];
    for (const { from, first, end } of nights) {
      const { entries } = generate({
        timeZone: "America/Chicago",
        startsAt: Date.parse(from),
        through: Date.parse(from) + 10 * 60 * MINUTE,
        infomercials: nightly(infomercials(3, 30)),
      });
      const aired = entries.filter(isInfomercial).map(clock);
      expect(aired[0]).toBe(first);
      expect(entries.map(clock)[entries.findLastIndex(isInfomercial) + 1]).toBe(
        end,
      );
    }
  });
});

describe("choosing the next infomercial", () => {
  it("passes over one outside its hours and airs the next at once", () => {
    const early = { startMinute: 120, endMinute: 180 };
    const { entries } = generate({
      startsAt: at("1:30"),
      infomercials: nightly([
        ...infomercials(2),
        infomercial("info-early", 28, { hours: [early] }),
      ]),
      through: at("6:00", 5),
    });
    const nights = nightsOf(entries);
    const lateTurns = [...nights].flatMap(([day, aired]) => {
      for (const [index, entry] of aired.entries()) {
        if (entry.mediaItemId === "info-early") {
          expect(entry.startsAt).toBeLessThan(at("3:00", day));
        }
        expect(aired[index + 1]?.startsAt ?? entry.endsAt).toBe(entry.endsAt);
      }
      // The night goes on until not even one that may air at any hour fits.
      expect((aired.at(-1)?.endsAt ?? 0) + 28 * MINUTE).toBeGreaterThan(
        at("5:00", day),
      );
      return aired.filter(({ startsAt }) => startsAt >= at("3:00", day));
    });

    expect([...nights.keys()]).toEqual([0, 1, 2, 3, 4, 5]);
    expect(lateTurns.length).toBeGreaterThan(10);
    expect(ids(entries)).toContain("info-early");
  });

  it("never airs one longer than the window, which holds up no other", () => {
    const { entries } = generate({
      assignments: [show("e", 10)],
      infomercials: nightly(
        [...infomercials(2, 10), infomercial("info-long", 60)],
        {
          window: { startMinute: 120, endMinute: 150 },
        },
      ),
      through: at("6:00", 6),
    });

    expect(ids(entries)).not.toContain("info-long");
    // Shows of 10 minutes keep the clock, so every night has room for three.
    expect(
      [...nightsOf(entries)].map(([day, aired]) => [day, ...aired.map(clock)]),
    ).toEqual(
      [0, 1, 2, 3, 4, 5, 6].map((day) => [day, "02:00", "02:10", "02:20"]),
    );
  });

  it("leaves out of the cycle whatever it could never air", () => {
    const run = (programs: readonly Infomercial[]) =>
      generate({
        infomercials: nightly(programs),
        through: at("6:00", 6),
        createBlockId: sequentialBlockIds(),
      });
    const usable = infomercials(3);

    expect(run([...neverAirs, ...usable])).toEqual(run(usable));
  });

  it("tries another when the night's first does not fit what is left", () => {
    const long = infomercial("info-long", 55);
    const short = infomercial("info-short", 28);
    for (const channelSeed of [1, 2, 3, 4, 5, 6]) {
      const { entries } = generate({
        channelSeed,
        assignments: [show("e", 180)],
        startsAt: at("1:30"),
        infomercials: nightly([long, short]),
        through: at("5:00"),
      });
      expect(ids(entries)).toEqual(["e1", "info-short", "e2"]);
    }
  });

  it("takes the turn of a held one that does not fit, so more can follow", () => {
    const programs = [infomercial("info-held", 100), ...infomercials(2, 20)];
    const { entries } = generate({
      assignments: [show("e", 120)],
      startsAt: at("1:30"),
      infomercials: nightly(programs, {
        progress: {
          // Its turn came right after it had played, so it is held.
          shuffle: {
            ...SHUFFLE_START,
            placeMediaItemId: "info-held",
            lastMediaItemId: "info-1",
            heldMediaItemIds: ["info-held"],
          },
          lastStartedAt: at("2:00", -1),
        },
      }),
      through: at("4:30"),
    });

    expect(ids(entries).slice(0, 3)).toEqual(["e1", "info-2", "info-1"]);
  });

  it("carries the bucket's progress on infomercials alone, and returns it", () => {
    const result = generate({ infomercials: nightly(infomercials(3)) });

    for (const entry of result.entries) {
      expect(entry.infomercialProgress !== undefined).toBe(
        isInfomercial(entry),
      );
    }
    const last = result.entries.findLast(isInfomercial);
    expect(last?.infomercialProgress).toMatchObject({
      shuffle: { lastMediaItemId: last?.mediaItemId },
      lastStartedAt: last?.startsAt,
    });
    expect(result.infomercialProgress).toEqual(last?.infomercialProgress);
  });
});

describe("a channel's window and its shows", () => {
  const busy: Partial<GenerateProgrammingOptions> = {
    timeZone: "America/Chicago",
    startsAt: at("0:00"),
    through: at("0:00", 3),
    marathons: { chancePercent: 50, minOrdinaryRounds: 1 },
    assignments: [
      {
        ...show("a", 22),
        ordinary: { kind: "airtime", minutes: 60 },
        marathon: { kind: "airtime", minutes: 180 },
      },
      { ...show("b", 43), playbackMode: "random" },
      { ...show("late", 11), participation: "rule_only" },
      itemAssignment(
        "film",
        scheduleMedia("film", { durationMs: 95 * MINUTE }),
      ),
    ],
    rules: [
      programmingRule("night", ["show-late"], {
        behavior: "feature",
        conditions: { window: { startMinute: 23 * 60, endMinute: 240 } },
      }),
    ],
    reservations: [
      // 3:00 AM in Chicago, inside the first night.
      itemsReservation("special", at("9:00"), at("9:30"), [
        scheduleMedia("special", { durationMs: 25 * MINUTE }),
      ]),
      collectionReservation(
        "block",
        at("8:30", 1),
        at("9:15", 1),
        "c-a",
        numberedMedia("a", 40, 22),
      ),
      // Nothing fits, so it leaves no block behind.
      itemsReservation("dark", at("9:00", 2), at("9:10", 2), [
        scheduleMedia("too-long", { durationMs: 25 * MINUTE }),
      ]),
    ],
  };
  const bucket = nightly([
    ...infomercials(3),
    infomercial("info-hour", 58),
    infomercial("info-two-hours", 118),
    infomercial("info-late", 14, {
      hours: [{ startMinute: 240, endMinute: 300 }],
    }),
  ]);
  const breaks = {
    settings: defaultBreakSettings,
    buckets: { ...EMPTY_BUCKETS, commercials: bucketClips("ad", 40) },
    progress: CLIPS_START,
    previousProgramEndsAt: null,
    breakPoints: new Map(),
    movieIds: new Set<string>(),
  };

  it.each([
    { name: "without breaks", breaks: undefined },
    { name: "with breaks", breaks },
  ])("generates the same in chunks of any size, $name", ({ breaks }) => {
    const run = (chunkSize: number) =>
      generateInChunks(
        options({
          ...busy,
          breaks,
          infomercials: bucket,
          createBlockId: sequentialBlockIds(),
        }),
        chunkSize,
      );
    const whole = run(5000);

    expect(whole.entries.filter(isInfomercial).length).toBeGreaterThan(5);
    expect(run(1)).toEqual(whole);
    expect(run(3)).toEqual(whole);
  });

  it("shows break planning the infomercials that really follow", () => {
    const given = options({
      startsAt: at("1:30"),
      through: at("4:00"),
      infomercials: nightly(infomercials(6, 20)),
      breaks,
    });
    const foreseen: (string | undefined)[] = [];
    const timing = breakTiming(given, (dryRun, dryTiming) => {
      const result = runProgramming(dryRun, dryTiming);
      foreseen.push(generatedProgramming(result).entries[0]?.mediaItemId);
      return result;
    });
    const { entries } = generatedProgramming(runProgramming(given, timing));

    expect(entries.filter(isInfomercial).length).toBeGreaterThan(4);
    expect(foreseen.slice(0, -1)).toEqual(ids(entries.slice(1)));
  });

  it.each([
    { name: "empty", programs: [] },
    {
      name: "unschedulable",
      programs: neverAirs,
    },
  ])("changes nothing with an $name bucket", ({ programs }) => {
    for (const lineup of [busy, { ...busy, breaks }]) {
      const without = generate({
        ...lineup,
        createBlockId: sequentialBlockIds(),
      });
      const given = generate({
        ...lineup,
        createBlockId: sequentialBlockIds(),
        infomercials: nightly(programs),
      });
      expect(JSON.stringify(given)).toBe(JSON.stringify(without));
    }
  });

  it("needs a show that can air, even with a full bucket", () => {
    const start = { startsAt: at("2:30"), infomercials: bucket };
    expect(generateProgramming(options({ ...start, assignments: [] }))).toEqual(
      {
        kind: "unschedulable",
        reason: "no_programming_assignment",
      },
    );
    expect(
      generateProgramming(
        options({
          ...start,
          assignments: [
            itemAssignment(
              "gone",
              scheduleMedia("gone", { status: "missing" }),
            ),
          ],
        }),
      ),
    ).toEqual({ kind: "unschedulable", reason: "no_schedulable_media" });
  });

  it("airs none around a Special on a channel with no shows", () => {
    const { entries } = generate({
      assignments: [],
      startsAt: at("2:00"),
      infomercials: bucket,
      reservations: [
        itemsReservation("special", at("3:00"), at("3:30"), [
          scheduleMedia("special", { durationMs: 25 * MINUTE }),
        ]),
      ],
    });

    expect(ids(entries)).toEqual(["special"]);
  });
});
